import Link from 'next/link';

export default function Brand() {
  return <Link href="/" className="brand" aria-label="AXIA 首页">
    <svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24">
      <path fill="currentColor" d="M1 22 12 1l11 21h-6L12 12 7 22z"/>
      <path fill="#50aaf4" d="m8.7 18.5 3.3-6.6 3.3 6.6z"/>
    </svg>AXIA
  </Link>;
}
