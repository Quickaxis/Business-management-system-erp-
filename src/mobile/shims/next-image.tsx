import * as React from "react";

export interface ImageProps
  extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> {
  src: string | { src: string };
  alt: string;
  width?: number;
  height?: number;
  fill?: boolean;
  priority?: boolean;
  unoptimized?: boolean;
  quality?: number;
}

export default function Image({
  src,
  alt,
  width,
  height,
  fill,
  priority: _priority,
  unoptimized: _unoptimized,
  quality: _quality,
  style,
  ...rest
}: ImageProps) {
  void _priority;
  void _unoptimized;
  void _quality;

  const rawSrc = typeof src === "string" ? src : src.src;
  const resolvedSrc = rawSrc.startsWith("/") ? `.${rawSrc}` : rawSrc;

  const mergedStyle: React.CSSProperties | undefined = fill
    ? {
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: "cover",
        ...style,
      }
    : style;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={resolvedSrc}
      alt={alt}
      width={fill ? undefined : width}
      height={fill ? undefined : height}
      style={mergedStyle}
      {...rest}
    />
  );
}
