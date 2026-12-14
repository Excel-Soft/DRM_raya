import { Router, Request, Response } from "express";
import { db } from "../db";
import { notifications } from "../../shared/schema";
import { and, count, eq } from "drizzle-orm";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  try {
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const userNotifications = await db.query.notifications.findMany({
      where: eq(notifications.userId, userId),
      orderBy: (n, { desc }) => [desc(n.createdAt)],
      limit: 50,
    });
    return res.json(userNotifications);
  } catch (error) {
    console.error("Error fetching notifications:", error);
    return res.status(500).json({ error: "Failed to fetch notifications" });
  }
});

// Full history for the "View All Activity" page: paginated, optional unread-only filter.
router.get("/all", async (req: Request, res: Response) => {
  try {
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? "25"), 10) || 25));
    const unreadOnly = String(req.query.status || "").toLowerCase() === "unread";
    const mine = eq(notifications.userId, userId);
    const unreadCond = and(mine, eq(notifications.readStatus, "UNREAD"));
    const where = unreadOnly ? unreadCond : mine;
    const [rows, [{ total }], [{ unread }]] = await Promise.all([
      db.query.notifications.findMany({
        where,
        orderBy: (n, { desc }) => [desc(n.createdAt)],
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
      db.select({ total: count() }).from(notifications).where(where),
      db.select({ unread: count() }).from(notifications).where(unreadCond),
    ]);
    return res.json({ data: rows, page, pageSize, total: Number(total), unread: Number(unread) });
  } catch (error) {
    console.error("Error fetching notification history:", error);
    return res.status(500).json({ error: "Failed to fetch notifications" });
  }
});

router.put("/:id/read", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    // only the owner can mark their notification read
    await db.update(notifications)
      .set({ readStatus: "READ" })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
    return res.json({ success: true });
  } catch (error) {
    console.error("Error marking notification as read:", error);
    return res.status(500).json({ error: "Failed to mark as read" });
  }
});

router.put("/read-all", async (req: Request, res: Response) => {
  try {
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    await db.update(notifications)
      .set({ readStatus: "READ" })
      .where(and(eq(notifications.userId, userId), eq(notifications.readStatus, "UNREAD")));
    return res.json({ success: true });
  } catch (error) {
    console.error("Error marking all notifications as read:", error);
    return res.status(500).json({ error: "Failed to mark all as read" });
  }
});

export const notificationRouter = router;
