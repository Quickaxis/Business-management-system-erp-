import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#080817", borderRadius: 112, border: "3px solid #7854ff", color: "white" }}>
      <svg width="140" height="140" viewBox="0 0 512 512" fill="none">
        <defs><linearGradient id="flow" x1="100" y1="420" x2="410" y2="110"><stop stopColor="#20D4F5"/><stop offset=".5" stopColor="#4937F5"/><stop offset="1" stopColor="#B35CFF"/></linearGradient><linearGradient id="white" x1="170" y1="120" x2="360" y2="300"><stop stopColor="#fff"/><stop offset="1" stopColor="#D9D5FF"/></linearGradient></defs>
        <path d="M170 128h145c65 0 105 39 105 93 0 35-18 62-48 78 24 16 37 42 37 73 0 56-43 94-110 94H112l39-91c17-40 47-62 91-62h74c27 0 43-13 43-34 0-20-16-33-43-33H142l28-118Z" fill="url(#flow)"/><path d="M170 128h145c65 0 105 39 105 93 0 34-17 60-47 77l-42 24c22-14 34-31 34-53 0-20-16-33-43-33H142l28-108Z" fill="url(#white)"/>
      </svg>
    </div>, { ...size }
  );
}
