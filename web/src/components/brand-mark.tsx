import { useBranding } from "@/lib/branding"

export function BrandMark() {
  const { logo } = useBranding()
  return logo ? (
    <img
      src={logo}
      alt=""
      className="size-8 shrink-0 rounded-lg object-contain"
    />
  ) : (
    <span className="brand-mark shrink-0">
      <svg
        viewBox="0.5 1.5 33 32"
        fill="none"
        aria-hidden="true"
        className="size-5"
      >
        <path
          fill="currentColor"
          d="M2 14a2 2 0 0 1 2-2h15c2.1 0 3.5.9 4.5 2.4l1.4-2.2C22.9 11.2 20.9 9.6 21.3 8c1.5-.5 4.2.2 5.8 2.4 1.6-2.2 4.3-2.9 5.8-2.4.4 1.7-1.9 3.3-5 4.2l-1.7 5.6C23.4 25.6 20.2 28 15.5 28H5.5A3.5 3.5 0 0 1 2 24.5ZM7.9 10.2h2.2V7.2H7.9ZM4 8.2h2.2V5.4H4Zm7.8 0H14V5.4h-2.2Z"
        />
      </svg>
    </span>
  )
}
