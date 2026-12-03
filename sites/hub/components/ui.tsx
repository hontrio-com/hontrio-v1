// Small pieces shared by the header and the sections (server-safe: no hooks).

export function cx(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(' ')
}

/** The black button. Size and radius come from the caller (h-*, px-*, rounded-*). */
export const pill =
  'group relative inline-flex items-center justify-center gap-1.5 overflow-hidden bg-ink font-semibold text-white ' +
  'shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_8px_22px_-8px_rgba(0,0,0,0.55)] transition-[background-color,transform] ' +
  'hover:bg-[#1f1f1f] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

/** The light that sweeps across the black button on hover. */
export function Shine() {
  return (
    <span
      aria-hidden
      className="absolute inset-0 -translate-x-full bg-linear-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-full motion-reduce:hidden"
    />
  )
}
