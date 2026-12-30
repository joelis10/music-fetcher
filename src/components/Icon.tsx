const paths = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 4 4',
  discover: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm3.5 5.500-2 5-5 2 2-5 5-2Z',
  activity: 'M12 4v11m-5-5 5 5 5-5M5 20h14',
  settings: 'M4 7h10m4 0h2M4 17h2m4 0h10M16 5v4M8 15v4',
  plus: 'M12 5v14M5 12h14',
  check: 'm5 12.500 4.500 4.500L19 7.500',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 4v4l3 2',
  library: 'M4 4v16M8 8v12M12 6v14m4-14 4 14',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-8v.010',
  warning: 'M12 4 2.500 20h19L12 4Zm0 6v4.500m0 2.500v.010',
  ignored: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM5.700 5.700l12.600 12.600',
  close: 'm6 6 12 12M18 6 6 18',
}
const filled = {
  play: 'M8 5.500v13l11-6.500-11-6.500Z',
  pause: 'M7 5h3.500v14H7zM13.500 5H17v14h-3.500z',
  sparkles:
    'M9.500 6Q10.600 12.400 17 13.500 10.600 14.600 9.500 21 8.400 14.600 2 13.500 8.400 12.400 9.500 6ZM17.500 2Q18.100 5.400 21.500 6 18.100 6.600 17.500 10 16.900 6.600 13.500 6 16.900 5.400 17.500 2ZM19 15.500Q19.450 18.050 22 18.500 19.450 18.950 19 21.500 18.550 18.950 16 18.500 18.550 18.050 19 15.500Z',
}
export type IconName = keyof typeof paths | keyof typeof filled

export function Icon({ name }: { name: IconName }) {
  if (name in filled) {
    return (
      <svg className="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d={filled[name as keyof typeof filled]} />
      </svg>
    )
  }
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name as keyof typeof paths]} />
    </svg>
  )
}
