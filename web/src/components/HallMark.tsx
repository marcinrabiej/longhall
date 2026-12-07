// 0.18.15: the Longhall mark (longhall.ai mark.svg, the same figure as Longhall.app's icon) in place of
// the round dot next to the name: a hall with two dragon heads on the roof, dark on gold.
export function HallMark({ size = 20 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="15" fill="#d9ae74" />
      <g fill="#17201f"><path d="m22 30-9-8H6v-7h7l1-7 9 6 2 8 6 4Z" /><path d="m42 30 9-8h7v-7h-7l-1-7-9 6-2 8-6 4Z" /></g>
      <g stroke="#17201f" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 34 32 20l21 14M16 32v21h32V32M26 53V40h12v13" /></g>
      <path d="m32 28 4 5-4 5-4-5Z" fill="#17201f" />
    </svg>
  );
}
