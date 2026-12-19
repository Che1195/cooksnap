import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isOptimizedImageUrl } from "./image-url";
import { RecipeImage } from "@/components/recipe-image";

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    fill: _fill,
    priority: _priority,
    ...rest
  }: {
    src: string;
    alt: string;
    fill?: boolean;
    priority?: boolean;
  }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} data-next-image="true" {...rest} />
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("isOptimizedImageUrl", () => {
  it("allows same-origin paths and Convex storage HTTPS hosts", () => {
    expect(isOptimizedImageUrl("/icons/icon-192.png")).toBe(true);
    expect(isOptimizedImageUrl("https://happy-otter-123.convex.cloud/api/storage/abc")).toBe(true);
    expect(isOptimizedImageUrl("https://happy-otter-123.convex.site/api/storage/abc")).toBe(true);
  });

  it("allows a custom HTTPS NEXT_PUBLIC_CONVEX_URL host", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://convex.cooksnap.example");
    expect(isOptimizedImageUrl("https://convex.cooksnap.example/api/storage/abc")).toBe(true);
    expect(isOptimizedImageUrl("https://evil.example/image.jpg")).toBe(false);
  });

  it("rejects arbitrary third-party hosts, protocol-relative URLs, HTTP, and data URIs", () => {
    expect(isOptimizedImageUrl("https://blog.example.com/photo.jpg")).toBe(false);
    expect(isOptimizedImageUrl("http://happy-otter-123.convex.cloud/api/storage/abc")).toBe(false);
    expect(isOptimizedImageUrl("//cdn.example.com/photo.jpg")).toBe(false);
    expect(isOptimizedImageUrl("data:image/png;base64,AAAA")).toBe(false);
    expect(isOptimizedImageUrl("")).toBe(false);
  });
});

describe("RecipeImage", () => {
  it("uses next/image for Convex storage URLs and plain <img> for unpersisted external URLs", () => {
    const { rerender } = render(
      <RecipeImage
        src="https://happy-otter-123.convex.cloud/api/storage/abc"
        alt="Soup"
        width={64}
        height={64}
      />,
    );
    expect(screen.getByAltText("Soup").getAttribute("data-next-image")).toBe("true");

    rerender(
      <RecipeImage
        src="https://third-party.example.com/soup.jpg"
        alt="Soup"
        width={64}
        height={64}
      />,
    );
    const externalImg = screen.getByAltText("Soup");
    expect(externalImg.getAttribute("data-next-image")).toBeNull();
    expect(externalImg.getAttribute("referrerpolicy")).toBe("no-referrer");
  });
});
