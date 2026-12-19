"use client";

import type { CSSProperties } from "react";
import Image from "next/image";
import { isOptimizedImageUrl } from "@/lib/image-url";

interface RecipeImageBaseProps {
  src: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  sizes?: string;
  priority?: boolean;
  loading?: "lazy" | "eager";
}

type RecipeImageProps =
  | (RecipeImageBaseProps & { fill: true; width?: never; height?: never })
  | (RecipeImageBaseProps & { fill?: false; width: number; height: number });

/**
 * Renders Convex-hosted recipe images through `next/image` and unpersisted
 * external or data-URI images through a plain `<img>` so `/_next/image` never
 * proxies arbitrary third-party hosts.
 */
export function RecipeImage({
  src,
  alt,
  className,
  style,
  sizes,
  priority,
  loading,
  fill,
  width,
  height,
}: RecipeImageProps) {
  if (isOptimizedImageUrl(src)) {
    if (fill) {
      return (
        <Image
          src={src}
          alt={alt}
          fill
          className={className}
          style={style}
          sizes={sizes}
          priority={priority}
          loading={loading}
        />
      );
    }
    return (
      <Image
        src={src}
        alt={alt}
        width={width}
        height={height}
        className={className}
        style={style}
        sizes={sizes}
        priority={priority}
        loading={loading}
      />
    );
  }

  const fillClass = fill ? "absolute inset-0 h-full w-full" : "";
  const combinedClass = [fillClass, className].filter(Boolean).join(" ");

  return (
    // eslint-disable-next-line @next/next/no-img-element -- Unpersisted external/data URLs intentionally bypass /_next/image.
    <img
      src={src}
      alt={alt}
      width={fill ? undefined : width}
      height={fill ? undefined : height}
      className={combinedClass || undefined}
      style={style}
      loading={loading ?? (priority ? "eager" : "lazy")}
      referrerPolicy="no-referrer"
    />
  );
}
