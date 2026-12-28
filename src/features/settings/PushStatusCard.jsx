// src/features/settings/PushStatusCard.jsx
//
// Settings → Automations: is this iPhone registered for push, and if not, which
// step stopped it? Answered on the phone itself, without a Mac. The status comes
// from pushRegistration.js, which only runs in the iOS app, so on the website
// there is nothing to show and the card is not rendered.
import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { C } from "@/shared/utils/helpers";
import { IS_IOS_APP } from "@/core/platform";
import {
  getPushStatus,
  retryPushRegistration,
  subscribePushStatus,
} from "@/shared/utils/pushRegistration";
import { Btn, Callout, Card, SectionTitle, Stack, Text } from "@/shared/components/UIPrimitives";

const TONE = {
  registered: "success",
  denied: "warn",
  error: "danger",
};

export default function PushStatusCard({ t }) {
  const [status, setStatus] = useState(getPushStatus);

  useEffect(() => subscribePushStatus(setStatus), []);

  if (!IS_IOS_APP) return null;

  const label = t[`stPushState_${status.state}`] || status.state;
  const detail =
    status.state === "error"
      ? `${t.stPushFailedAt} ${t[`stPushStep_${status.step}`] || status.step}: ${status.error}`
      : null;

  return (
    <Card pad="lg" style={{ marginBottom: 20 }}>
      <Stack gap={1} style={{ marginBottom: 14 }}>
        <SectionTitle icon={Smartphone} size="lg">
          {t.stPushTitle}
        </SectionTitle>
        <Text as="p" size="base" color={C.sub} style={{ margin: 0, lineHeight: 1.6 }}>
          {t.stPushDesc}
        </Text>
      </Stack>

      <Stack gap={3} align="flex-start">
        <Callout tone={TONE[status.state] || "info"} style={{ alignSelf: "stretch" }}>
          <Stack gap={1}>
            <span>
              <strong>{t.stPushThisPhone}</strong> {label}
            </span>
            {detail && <span>{detail}</span>}
          </Stack>
        </Callout>
        {status.state !== "registered" && (
          <Btn v="outline" sz="sm" onClick={() => retryPushRegistration()}>
            {t.stPushRetry}
          </Btn>
        )}
      </Stack>
    </Card>
  );
}
