import { eq } from "drizzle-orm";
import { workspaceSettings, type withOrgTx } from "../db/index.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

export async function workspaceAiEnabled(tx: OrgTx, orgId: string): Promise<boolean> {
  const [row] = await tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId));
  return row?.settings.aiEnabled === true;
}
