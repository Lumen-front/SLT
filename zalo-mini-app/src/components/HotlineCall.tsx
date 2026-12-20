import { openPhone } from "zmp-sdk";

interface HotlineCallProps {
  label?: string;
  phoneNumber: string;
}

export function HotlineCall({ label = "Call Fire Team Hotline", phoneNumber }: HotlineCallProps) {
  const handleCall = () => {
    openPhone({ phoneNumber });
  };

  return (
    <button
      type="button"
      onClick={handleCall}
      style={{
        width: "100%",
        minHeight: "48px",
        borderRadius: "10px",
        border: "none",
        background: "#DC2626",
        color: "#FFFFFF",
        fontSize: "16px",
        fontWeight: 700,
        cursor: "pointer",
      }}
    >
      {label} ({phoneNumber})
    </button>
  );
}
