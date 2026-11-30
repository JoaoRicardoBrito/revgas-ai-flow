/** Junta classes, ignorando as vazias (como o `cn` do shadcn, sem Tailwind). */
export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}
