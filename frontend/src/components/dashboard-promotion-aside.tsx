import { PromotionBannerWidget } from "@/components/promotion-banner-widget";
import { cn } from "@/lib/utils";

/** Standard promotion block at the top of the right column on every role dashboard. */
export function DashboardPromotionAside({
  title = "Promotion Banners",
  className,
  titleClassName,
}: {
  title?: string;
  className?: string;
  titleClassName?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <h2
        className={cn(
          "text-sm font-bold text-slate-800 tracking-tight dark:text-zinc-100",
          titleClassName,
        )}
      >
        {title}
      </h2>
      <PromotionBannerWidget />
    </div>
  );
}
