import { DashboardPromotionAside } from "@/components/dashboard-promotion-aside";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

// PLACEHOLDER: the real developer-dashboard page was missing from this
// checkout (present in App.tsx's route table but absent from src/pages).
// Replace with the real implementation once it's restored.
export default function DeveloperDashboard() {
  return (
    <div className="p-4 space-y-4">
      <div className="flex justify-end">
        <DashboardPromotionAside className="w-full max-w-sm" />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Developer Dashboard</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            This page is a placeholder — the real developer-dashboard implementation is missing from this checkout.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
