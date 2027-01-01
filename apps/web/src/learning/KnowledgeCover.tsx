import { useState } from 'react';
import { knowledgeMediaUrl, type Kind } from './knowledge-desk';
import './knowledge-cover.css';

// Original illustrations for editions which predate cover uploads. The lamp story
// uses the very same component assets as the electronics workspace.
function Artwork({ kind, circuit }: { kind: Kind; circuit: boolean }) {
  return (
    <svg
      viewBox="0 0 320 180"
      aria-hidden="true"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <circle cx="160" cy="90" r="77" fill="#fff" opacity=".48" />
      <g stroke="currentColor" strokeWidth="3" opacity=".55">
        <path d="M56 45h12m-6-6v12m192 72h14m-7-7v14M250 36l5-6M68 134l-6 7" />
        <circle cx="49" cy="104" r="3" />
        <circle cx="270" cy="76" r="3" />
      </g>
      {circuit ? (
        <>
          <image
            href="/assets/electronics/component-database/components/power/battery-3v/component.svg"
            x="86"
            y="34"
            width="96"
            height="114"
            transform="rotate(-11 134 91)"
          />
          <image
            href="/assets/electronics/component-database/components/led/red/led_red_i099.svg"
            x="182"
            y="35"
            width="58"
            height="110"
            transform="rotate(15 211 90)"
          />
        </>
      ) : kind === 'news' ? (
        <g transform="rotate(-12 160 90)">
          <path d="M116 94l9 45h22l-11-45" fill="#274b76" />
          <rect x="91" y="67" width="62" height="41" rx="14" fill="#ef9247" />
          <path d="M132 68l70-31v100l-70-30Z" fill="#fff" stroke="#286099" strokeWidth="4" />
          <path d="M202 37v100" stroke="#286099" strokeWidth="11" />
          <path d="M221 87h16m-18-20 12-10m-12 50 12 10" stroke="#ef9247" strokeWidth="6" />
        </g>
      ) : kind === 'course' ? (
        <>
          <path fill="#11666d" d="M79 55h162v85q-40-10-81 4-41-14-81-4Z" />
          <path fill="#fff" d="M88 43q34-9 72 8v85q-38-17-72-8Z" />
          <path fill="#b9e6de" d="M232 43q-34-9-72 8v85q38-17 72-8Z" />
          <path
            d="M105 64l36 5m-36 13 36 5m-36 13 18 2m56-5 12-19 10 6 14-22"
            stroke="#297780"
            strokeWidth="5"
          />
          <path d="M181 28h17v33l-8-7-9 7Z" fill="#ef9247" />
        </>
      ) : (
        <g transform="rotate(-8 160 90)">
          <rect x="114" y="34" width="99" height="120" rx="10" fill="#4981be" />
          <rect x="105" y="26" width="99" height="120" rx="10" fill="white" />
          <path d="M124 50h60m-60 17h60m-60 17h42m-42 38h20" stroke="#4981be" strokeWidth="6" />
          <path d="M167 106l49-49 14 14-49 49-20 6Z" fill="#efa24d" />
          <path d="M167 106l14 14-20 6Z" fill="#274b76" />
        </g>
      )}
    </svg>
  );
}
export function KnowledgeCover({
  kind,
  cover,
  circuit = false,
  src,
  large = false,
}: {
  kind: Kind;
  cover?: string | null | undefined;
  circuit?: boolean | undefined;
  src?: string | undefined;
  large?: boolean;
}) {
  const [failed, fail] = useState('');
  const url = cover ? knowledgeMediaUrl(cover) + (large ? '' : '?width=640') : src;
  return (
    <span aria-hidden="true" className={'kd-art kd-art-' + kind}>
      {url && url !== failed ? (
        <img alt="" loading="lazy" decoding="async" src={url} onError={() => fail(url)} />
      ) : (
        <Artwork kind={kind} circuit={circuit} />
      )}
    </span>
  );
}
