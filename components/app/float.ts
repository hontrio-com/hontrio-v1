// =============================================
// Cum apare o fereastră mică deschisă de un buton (notificările, meniul
// magazinului, perioada de pe Dashboard), ca în cele mai multe platforme: din
// butonul care o deschide, cu o estompare scurtă și o apropiere abia
// simțită; se închide la fel, doar mai repede. Locul ferestrei nu se mai
// animă (vezi `[data-radix-popper-content-wrapper]` în app/globals.css).
// =============================================

export const popIn =
  // i18n-ignore: clase de stil
  'origin-(--radix-popper-transform-origin) duration-200 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.97] data-[state=closed]:duration-100'
