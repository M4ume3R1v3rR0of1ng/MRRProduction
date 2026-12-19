// src/features/settings/CompanyAlertsSettings.jsx
//
// Settings > Company Alerts, platform admins only: which companies to be notified about,
// by email and by push. Personal to whoever is signed in (supabase/72 lets a platform
// admin touch only their own rows), and the same list whichever company they are in.
// Each switch saves as it is flipped. Sending is notify-platform-followers.js.
import { useEffect, useState } from "react";
import { BellRing, Mail, Smartphone } from "lucide-react";
import { supabase } from "@/shared/utils/supabase";
import { useNotify } from "@/shared/context/NotificationContext";
import { C } from "@/shared/utils/helpers";
import {
  Callout,
  Card,
  Muted,
  Row,
  SectionTitle,
  Stack,
  Text,
  Toggle,
} from "@/shared/components/UIPrimitives";

const OFF = { email: false, push: false };

export default function CompanyAlertsSettings({ userId, t }) {
  const { showToast } = useNotify();
  const [companies, setCompanies] = useState(null); // null = loading
  const [alerts, setAlerts] = useState({});
  const [loadError, setLoadError] = useState("");
  const [savingId, setSavingId] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const [list, mine] = await Promise.all([
        supabase.rpc("admin_list_companies"),
        supabase.from("platform_company_alerts").select("company_id, email, push"),
      ]);
      if (!live) return;
      const error = list.error || mine.error;
      if (error) {
        setLoadError(error.message);
        return;
      }
      setAlerts(Object.fromEntries((mine.data || []).map((r) => [r.company_id, r])));
      setCompanies([...(list.data || [])].sort((a, b) => a.name.localeCompare(b.name)));
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  const toggle = async (companyId, channel) => {
    const { email, push } = alerts[companyId] || OFF;
    const next = { email, push, [channel]: !(channel === "email" ? email : push) };
    setSavingId(companyId);
    const { error } = await supabase
      .from("platform_company_alerts")
      .upsert(
        { user_id: userId, company_id: companyId, ...next, updated_at: new Date().toISOString() },
        { onConflict: "user_id,company_id" },
      );
    setSavingId(null);
    if (error) {
      showToast(`${t.stCouldNotSave} ${error.message}`, "error");
      return;
    }
    setAlerts((p) => ({ ...p, [companyId]: next }));
  };

  return (
    <Card pad="lg">
      <Stack gap={1} style={{ marginBottom: 16 }}>
        <SectionTitle icon={BellRing} size="lg">
          {t.stTabCompanyAlerts}
        </SectionTitle>
        <Text as="p" size="base" color={C.sub} style={{ margin: 0, lineHeight: 1.6 }}>
          {t.stCompanyAlertsDesc}
        </Text>
      </Stack>

      {loadError ? (
        <Callout tone="danger">
          {t.stCompanyAlertsLoadFail} {loadError}
        </Callout>
      ) : companies === null ? (
        <Muted>{t.stCompanyAlertsLoading}</Muted>
      ) : (
        companies.map((co, idx) => (
          <Row
            key={co.id}
            gap={4}
            justify="space-between"
            style={{ padding: "12px 0", borderTop: idx === 0 ? "none" : `1px solid ${C.bd}` }}
          >
            <Text size="base" weight="bold" color={C.navy} style={{ minWidth: 0 }}>
              {co.name}
            </Text>
            <Row
              gap={4}
              style={{
                flexShrink: 0,
                opacity: savingId === co.id ? 0.5 : 1,
                pointerEvents: savingId ? "none" : "auto",
              }}
            >
              {[
                { channel: "email", label: t.stChannelEmail, Icon: Mail },
                { channel: "push", label: t.stChannelPush, Icon: Smartphone },
              ].map(({ channel, label, Icon }) => (
                <Stack key={channel} gap={1} align="center">
                  <Muted as="span" size="2xs">
                    <Icon size={10} aria-hidden="true" /> {label}
                  </Muted>
                  <Toggle on={!!alerts[co.id]?.[channel]} onChange={() => toggle(co.id, channel)} />
                </Stack>
              ))}
            </Row>
          </Row>
        ))
      )}
    </Card>
  );
}
