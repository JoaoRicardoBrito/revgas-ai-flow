import { useEffect, useRef, useState } from 'react';
import {
  fetchDelivery,
  fetchMetrics,
  fetchProfiles,
  resetConversation,
  sendMessage,
  setScenario,
  type DeliveryStatus,
  type Metrics,
  type Outgoing,
  type Profile,
  type Scenario,
} from './api';
import { RotateCcw } from 'lucide-react';
import { Chat, type Entry } from './Chat';
import { DeliveryTracking } from './DeliveryTracking';
import { DemoControls } from './DemoControls';
import { History } from './History';
import { ProgressVsToday } from './ProgressVsToday';
import { StageBreakdown } from './StageBreakdown';
import { Stopwatch, useElapsed } from './Stopwatch';
import {
  markStep,
  onAnswer,
  onSend,
  stageTimes,
  type OrderTimer,
  type StepMark,
} from './timing';

const BASELINE_MS = 5 * 60_000;

/** Rótulo curto do perfil, para caber num chip. */
function shortLabel(profile: Profile): string {
  // "Cadastrado, sem pedidos" → "Sem pedidos": o que distingue vem depois.
  const label = profile.label
    .replace(/^cliente\s+/i, '')
    .split(', ')
    .at(-1);
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : profile.label;
}

export function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [phone, setPhone] = useState('');
  /** Uma conversa por telefone: trocar de cliente não apaga a outra. */
  const [chats, setChats] = useState<Record<string, Entry[]>>({});
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [timers, setTimers] = useState<Record<string, OrderTimer>>({});
  const [marks, setMarks] = useState<Record<string, StepMark[]>>({});
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [metrics, setMetrics] = useState<Metrics>();
  const [metricsFailed, setMetricsFailed] = useState(false);
  /** Conversa com venda criada, por telefone: a entrega acompanhada. */
  const [tracking, setTracking] = useState<Record<string, string>>({});
  /** Estado da entrega, por conversa. */
  const [deliveries, setDeliveries] = useState<
    Record<string, DeliveryStatus | null>
  >({});
  /** Mensagens da entrega já mostradas, por telefone. */
  const shownMessages = useRef<Record<string, Set<string>>>({});

  useEffect(() => {
    fetchProfiles().then(
      (list) => {
        setProfiles(list);
        setPhone(list[0]?.phone ?? '');
      },
      () => setLoadError(true),
    );
  }, []);

  function refreshMetrics() {
    fetchMetrics().then(
      (report) => {
        setMetrics(report);
        setMetricsFailed(false);
      },
      () => setMetricsFailed(true),
    );
  }

  useEffect(refreshMetrics, []);

  const append = (to: string, ...added: Entry[]) =>
    setChats((all) => ({ ...all, [to]: [...(all[to] ?? []), ...added] }));

  // Entrega simulada: depois da venda, pergunta a cada segundo até chegar.
  const trackedConversation = tracking[phone];
  const delivery = trackedConversation
    ? (deliveries[trackedConversation] ?? null)
    : null;
  const finished = delivery?.finished ?? false;
  useEffect(() => {
    if (!trackedConversation || finished) return undefined;
    const to = phone;
    let stopped = false;
    const poll = () => {
      fetchDelivery(trackedConversation).then(
        (status) => {
          if (stopped) return;
          setDeliveries((all) => ({ ...all, [trackedConversation]: status }));
          if (!status) {
            setTracking(({ [to]: _gone, ...rest }) => rest);
            return;
          }
          const seen = (shownMessages.current[to] ??= new Set());
          const fresh = status.messages.filter((m) => !seen.has(m.id));
          for (const m of fresh) seen.add(m.id);
          if (fresh.length) {
            append(
              to,
              ...fresh.map((m): Entry => ({
                from: 'bot',
                reply: { text: m.text },
                courier: m.courier,
              })),
            );
          }
        },
        () => undefined, // Falhou uma vez: tenta no próximo segundo.
      );
    };
    poll();
    const timer = setInterval(poll, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [phone, trackedConversation, finished]);

  /** "Novo pedido": encerra a conversa no servidor e limpa a tela. */
  async function restart() {
    const to = phone;
    setBusy(true);
    try {
      await resetConversation(to);
      const without = <T,>(all: Record<string, T>) => {
        const { [to]: _gone, ...rest } = all;
        return rest;
      };
      setChats(without);
      setTimers(without);
      setMarks(without);
      setTracking(without);
      delete shownMessages.current[to];
    } catch {
      append(to, system('Não foi possível recomeçar. Tente de novo.'));
    } finally {
      setBusy(false);
      refreshMetrics();
    }
  }

  async function prepare(scenario: Scenario, done: string) {
    const to = phone;
    setBusy(true);
    try {
      await setScenario(scenario);
      append(to, system(done));
    } catch {
      append(to, system('Não foi possível preparar o cenário.'));
    } finally {
      setBusy(false);
    }
  }

  async function send(message: Outgoing, shown: string) {
    const to = phone;
    const profile = profiles.find((p) => p.phone === to);
    setBusy(true);
    const previous = timers[to];
    const previousMarks = marks[to] ?? [];
    const sentAt = Date.now();
    const setTimer = (timer: OrderTimer | undefined) =>
      setTimers((all) => {
        const next = { ...all };
        if (timer) next[to] = timer;
        else delete next[to];
        return next;
      });
    const setStepMarks = (list: StepMark[]) =>
      setMarks((all) => ({ ...all, [to]: list }));

    const started = onSend(previous, sentAt);
    setTimer(started);
    const fresh: StepMark[] = [{ step: 'identifying', at: sentAt }];
    if (started !== previous) setStepMarks(fresh);
    append(to, { from: 'customer', reply: { text: shown } });

    try {
      const answer = await sendMessage(to, message);
      const now = Date.now();
      const timer = onAnswer(previous, answer, sentAt, now);
      setTimer(timer);
      if (timer !== previous) {
        const newConversation =
          previous?.conversationId != null &&
          previous.conversationId !== answer.conversationId;
        const base =
          started !== previous || newConversation ? fresh : previousMarks;
        setStepMarks(markStep(base, answer.step, now));
      }
      if (answer.step === 'sale_created') {
        const conversationId = answer.conversationId;
        setTracking((all) =>
          all[to] === conversationId ? all : { ...all, [to]: conversationId },
        );
      }
      if (profile) {
        setKinds((all) => ({
          ...all,
          [answer.conversationId]: shortLabel(profile),
        }));
      }
      append(
        to,
        ...answer.replies.map((reply): Entry => ({ from: 'bot', reply })),
        ...(answer.silenced
          ? [system('Conversa com atendente: o bot não responde.')]
          : []),
      );
    } catch {
      setTimer(previous);
      setStepMarks(previousMarks);
      append(to, system('Não foi possível enviar. Tente de novo.'));
    } finally {
      setBusy(false);
      refreshMetrics();
    }
  }

  const timer = timers[phone];
  const order = metrics?.orders.find(
    (o) => o.conversationId === timer?.conversationId,
  );
  const { elapsed, end, phase } = useElapsed(timer, order);
  const stepMarks = marks[phone] ?? [];
  const stages = stageTimes(stepMarks, timer?.startedAt ?? 0, end);
  const baselineMs = metrics?.baselineMs ?? BASELINE_MS;

  return (
    <div className="board">
      <main className="chat-col">
        <header className="bar">
          <div className="shop">
            <strong>Revenda Demonstração</strong>
            <small>Simulador · RevGás</small>
          </div>
          <div className="chips" role="group" aria-label="Cliente simulado">
            {profiles.map((p) => (
              <button
                key={p.phone}
                type="button"
                className="chip"
                aria-pressed={p.phone === phone}
                title={`${p.label} · ${p.phone}`}
                disabled={busy}
                onClick={() => setPhone(p.phone)}
              >
                {shortLabel(p)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="restart"
            title="Encerra a conversa deste cliente e começa um pedido novo"
            disabled={busy || !phone || !(chats[phone]?.length ?? 0)}
            onClick={() => void restart()}
          >
            <RotateCcw aria-hidden="true" />
            Novo pedido
          </button>
        </header>

        <div className="sticky-clock">
          <Stopwatch key={phone} elapsed={elapsed} phase={phase} compact />
        </div>

        <Chat
          key={phone}
          entries={chats[phone] ?? []}
          busy={busy}
          ready={Boolean(phone)}
          notice={
            loadError
              ? 'Simulador indisponível. Ele só funciona nesta máquina, com a RevGás simulada ou com a revenda de teste liberada.'
              : null
          }
          delivery={delivery}
          onSend={(message, text) => void send(message, text)}
        />
      </main>

      <aside className="time-col" aria-label="Tempo do pedido">
        <header className="bar">
          <strong>Tempo do pedido</strong>
          <small>Meta: abaixo dos 5 min de hoje</small>
        </header>
        <div className="time-body">
          <div className="big-clock">
            <Stopwatch key={phone} elapsed={elapsed} phase={phase} />
          </div>
          <ProgressVsToday
            elapsed={elapsed}
            phase={phase}
            baselineMs={baselineMs}
          />
          <StageBreakdown
            stages={stages}
            current={
              phase === 'running' ? (stepMarks.at(-1)?.step ?? null) : null
            }
          />
          {delivery && <DeliveryTracking delivery={delivery} />}
          <History metrics={metrics} failed={metricsFailed} kinds={kinds} />
          <DemoControls
            disabled={busy || !phone}
            onScenario={(scenario, done) => void prepare(scenario, done)}
          />
        </div>
      </aside>
    </div>
  );
}

function system(text: string): Entry {
  return { from: 'system', reply: { text } };
}
