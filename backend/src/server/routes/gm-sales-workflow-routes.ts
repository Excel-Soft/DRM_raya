import { Router, Request, Response } from "express";
import { getConfig } from "../services/gm-sales-config.service";

const router = Router();

router.get("/ui-config", async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: "Not authenticated" });
  }

  try {
    const { config } = await getConfig();
    res.json({
      success: true,
      data: {
        verificationManagerRequiredAfterQa: config.verificationManagerRequiredAfterQa,
        serviceExecutiveCanCreateGM: config.serviceExecutiveCanCreateGM,
        serviceExecutiveCanCreateManualInvoice: config.serviceExecutiveCanCreateManualInvoice,
      },
    });
  } catch {
    res.status(503).json({ error: "Workflow configuration is unavailable" });
  }
});

export const gmSalesWorkflowRouter = router;