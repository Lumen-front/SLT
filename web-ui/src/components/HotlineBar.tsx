import type { SnapshotHotline } from "../types";

interface HotlineBarProps {
  hotlines: SnapshotHotline[];
}

export function HotlineBar({ hotlines }: HotlineBarProps) {
  const list =
    hotlines.length > 0
      ? hotlines
      : [
          { id: -1, label: "PCCC Emergency", phone_number: "114", is_primary: true },
          { id: -2, label: "On-Site Fire Team", phone_number: "Not configured", is_primary: false },
        ];

  return (
    <div className="hotline-bar" role="region" aria-label="Emergency Hotlines">
      <span className="hotline-title">EMERGENCY HOTLINES</span>
      <div className="hotline-list">
        {list.map((h) => (
          <a
            key={h.id}
            className={`hotline-chip ${h.is_primary ? "primary" : ""}`}
            href={/^\+?\d+$/.test(h.phone_number.replace(/\s+/g, "")) ? `tel:${h.phone_number}` : undefined}
          >
            <span className="hotline-label">{h.label}:</span>
            <strong className="hotline-num">{h.phone_number}</strong>
          </a>
        ))}
      </div>
    </div>
  );
}
