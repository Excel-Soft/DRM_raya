import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequestJson } from "@/lib/queryClient";
import { cn } from "@/lib/utils";

type Promotion = {
  id: string;
  bannerUrl: string | null;
  title?: string | null;
};

// Company-wide (or role-targeted — see drm/promotion.tsx's Target Role field) banner carousel.
// GET /api/drm/promotions?scope=banner returns approved + active promotions for the caller's role.
// The one banner used on every role dashboard (via DashboardPromotionAside).
const LEGACY_PROMO_BASE =
  (import.meta.env.VITE_LEGACY_PROMOTION_ASSET_BASE as string | undefined)?.replace(/\/?$/, "/") ||
  "https://webexcels.pk/drm/assets/images/promotions/";

function resolveBannerSrc(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const raw = url.trim();
  if (/^https?:\/\//i.test(raw) || raw.startsWith("data:") || raw.startsWith("/")) return raw;
  return LEGACY_PROMO_BASE + raw.split("/").map((p) => encodeURIComponent(p)).join("/");
}

// Banners are designed at 1600 x 438; the box keeps that shape so the whole image shows (no cropping).
const BANNER_ASPECT = "aspect-[1600/438]";

export function PromotionBannerWidget({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const [bannerIndex, setBannerIndex] = useState(0);
  // Slides whose image fails to load are dropped instead of showing a placeholder.
  const [failed, setFailed] = useState<Set<string>>(() => new Set());

  const promotionsQuery = useQuery<{ data: Promotion[] }>({
    queryKey: ["/api/drm/promotions", "banner"],
    queryFn: () => apiRequestJson<{ data: Promotion[] }>("GET", "/api/drm/promotions?scope=banner"),
  });
  const slides = useMemo(
    () =>
      (promotionsQuery.data?.data ?? [])
        .map((p) => ({ ...p, src: resolveBannerSrc(p.bannerUrl) }))
        .filter((p): p is Promotion & { src: string } => !!p.src && !failed.has(p.id)),
    [promotionsQuery.data, failed],
  );
  const count = slides.length;
  const index = count ? bannerIndex % count : 0;
  const active = slides[index];

  // Auto-advance every 5s when there's more than one banner.
  useEffect(() => {
    if (count <= 1) return;
    const id = setInterval(() => setBannerIndex((i) => (i + 1) % count), 5000);
    return () => clearInterval(id);
  }, [count]);

  if (promotionsQuery.isLoading) {
    return <Skeleton className={cn("w-full rounded-xl", BANNER_ASPECT)} />;
  }

  if (!active) {
    if (hideWhenEmpty) return null;
    return (
      <Card className="dashboard-card overflow-hidden h-16 flex items-center justify-center text-sm text-muted-foreground">
        No active promotions
      </Card>
    );
  }

  return (
    <Card className={cn("dashboard-card overflow-hidden relative w-full group bg-white p-0 dark:bg-zinc-900", BANNER_ASPECT)}>
      <img
        key={active.id}
        src={active.src}
        alt={active.title || "Promotion banner"}
        title={active.title || undefined}
        className="absolute inset-0 h-full w-full object-contain"
        onError={() => setFailed((prev) => new Set(prev).add(active.id))}
      />
      {count > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous promotion"
            title="Previous"
            onClick={() => setBannerIndex((i) => (i - 1 + count) % count)}
            className="absolute left-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-white/85 flex items-center justify-center shadow opacity-0 group-hover:opacity-100 hover:bg-white transition-opacity"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Next promotion"
            title="Next"
            onClick={() => setBannerIndex((i) => (i + 1) % count)}
            className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-white/85 flex items-center justify-center shadow opacity-0 group-hover:opacity-100 hover:bg-white transition-opacity"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 flex gap-1.5 rounded-full bg-black/25 px-2 py-1">
            {slides.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Show promotion ${i + 1}`}
                onClick={() => setBannerIndex(i)}
                className={cn("h-1.5 w-1.5 rounded-full transition-colors", i === index ? "bg-white" : "bg-white/50")}
              />
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
