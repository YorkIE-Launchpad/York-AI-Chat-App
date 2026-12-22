/** Merge class names (shadcn-style; no tailwind-merge in this project). */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}
