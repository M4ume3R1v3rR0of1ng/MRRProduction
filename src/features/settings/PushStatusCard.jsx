// src/features/settings/PushStatusCard.jsx
//
// Settings → Automations: "does push actually reach me?", answered without a Mac.
//
// The status line is this device's own registration (see pushRegistration.js),
// which only exists in the iOS app. The test button works from anywhere: it asks
// send-push to buzz every phone registered to the signed-in person, and shows what
// came back — how many phones the server has for them, how many Apple accepted,
// and Apple's own reason when it refused. A push that "sent" to zero phones used
// to look exactly like one that worked.
import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { C } from "@/shared/utils/helpers";
import { IS_IOS_APP } from "@/core/platform";
import {
  getPushStatus,
  retryPushRegistration,
  subscribePushStatus,
} from "@/shared/utils/pushRegistration";
import { sendPushNotice } from "@/shared/utils/pushNotice";
import {
  Btn,
  Callout,
  Card,
  Row,
  SectionTitle,
  Stack,
  Text,
} from "@/shared/components/UIPrimitives";

const TONE = {
  registered: "success",
  denied: "warn",
  error: "danger",
};

/** Pure: the sentence for a test push result. Exported for tests. */
export function describeTestResult(r, t) {
  if (!r) return null;
  if (!r.success) return { tone: "danger", text: `${t.stPushTestFailed} ${r.error || ""}`.trim() };
  if (r.skipped) return { tone: "danger", text: `${t.stPushTestFailed} ${r.skipped}` };
  const devices = Number(r.devices) || 0;
  const pushed = Number(r.pushed) || 0;
  if (devices === 0) return { tone: "warn", text: t.stPushTestNoDevices };
  const text = t.stPushTestSent.replace("{pushed}", pushed).replace("{devices}", devices);
  const errors = Array.isArray(r.errors) && r.errors.length ? ` ${r.errors.join("; ")}` : "";
  return { tone: pushed === devices ? "success" : "danger", text: text + errors };
}

export default function PushStatusCard({ t, email }) {
  const [status, setStatus] = useState(getPushStatus);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => subscribePushStatus(setStatus), []);

  const sendTest = async () => {
    setTesting(true);
    setResult(null);
    const r = await sendPushNotice({
      to: [
        String(email || "")
          .trim()
          .toLowerCase(),
      ],
      title: t.stPushTestTitle,
      body: t.stPushTestBody,
      route: "/settings",
    });
    setResult(r);
    setTesting(false);
  };

  const label = t[`stPushState_${status.state}`] || status.state;
  const detail =
    status.state === "error"
      ? `${t.stPushFailedAt} ${t[`stPushStep_${status.step}`] || status.step}: ${status.error}`
      : null;
  const shown = describeTestResult(result, t);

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

      <Stack gap={3}>
        {IS_IOS_APP && (
          <Callout tone={TONE[status.state] || "info"}>
            <strong>{t.stPushThisPhone}</strong> {label}
            {detail && <div style={{ marginTop: 4 }}>{detail}</div>}
          </Callout>
        )}
        {shown && <Callout tone={shown.tone}>{shown.text}</Callout>}
        <Row gap={3} wrap>
          <Btn v="primary" sz="sm" onClick={sendTest} disabled={testing || !email}>
            {testing ? t.stPushTesting : t.stPushTest}
          </Btn>
          {IS_IOS_APP && status.state !== "registered" && (
            <Btn v="outline" sz="sm" onClick={() => retryPushRegistration()}>
              {t.stPushRetry}
            </Btn>
          )}
        </Row>
      </Stack>
    </Card>
  );
}
