// src/features/settings/RequiredNotificationsCard.jsx
//
// Settings → Automations, admins only: which notifications people cannot switch off
// themselves on their Profile page. Stored in notification_rules (supabase/73), which
// only an admin can write; set_my_notification_prefs enforces it on every save.
// An admin can still switch a required one for a single person under Settings → Users.
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { supabase } from "@/shared/utils/supabase";
import { useNotify } from "@/shared/context/NotificationContext";
import { C } from "@/shared/utils/helpers";
import { NOTIFICATIONS, requiredKeys } from "@/shared/utils/notificationCatalog";
import {
  Btn,
  Callout,
  Card,
  Row,
  SectionTitle,
  Stack,
  Text,
} from "@/shared/components/UIPrimitives";

const GROUPS = [...new Set(NOTIFICATIONS.map((n) => n.group))];

export default function RequiredNotificationsCard({ companyId, userId }) {
  const { showToast } = useNotify();
  const [required, setRequired] = useState(null); // null = loading
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    let live = true;
    supabase
      .from("notification_rules")
      .select("required")
      .eq("company_id", companyId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!live) return;
        if (error) setLoadError(error.message);
        else setRequired(requiredKeys(data?.required));
      });
    return () => {
      live = false;
    };
  }, [companyId]);

  const flip = (key) =>
    setRequired((r) => (r.includes(key) ? r.filter((k) => k !== key) : [...r, key]));

  const save = async () => {
    setSaving(true);
    const { error } = await supabase.from("notification_rules").upsert(
      {
        company_id: companyId,
        required,
        updated_at: new Date().toISOString(),
        updated_by: userId || null,
      },
      { onConflict: "company_id" },
    );
    setSaving(false);
    if (error) {
      showToast(`Not saved: ${error.message}`, "error");
      return;
    }
    showToast("Required notifications saved.", "success");
  };

  return (
    <Card pad="lg" style={{ marginTop: 16 }}>
      <Stack gap={1} style={{ marginBottom: 14 }}>
        <SectionTitle icon={Lock} size="lg">
          Required notifications
        </SectionTitle>
        <Text as="p" size="base" color={C.sub} style={{ margin: 0, lineHeight: 1.6 }}>
          Everyone can switch their own notifications on their Profile page, except the ones ticked
          here. Those stay on, unless you turn one off for a person under Users → Notifications. A
          row switched off above still reaches nobody.
        </Text>
      </Stack>

      {loadError ? (
        <Callout tone="danger" size="sm">
          Could not load the required list: {loadError}
        </Callout>
      ) : required === null ? (
        <Text size="base" color={C.sub}>
          Loading…
        </Text>
      ) : (
        <>
          <Stack gap={4}>
            {GROUPS.map((group) => (
              <Stack key={group} gap={1}>
                <Text as="h4" size="sm" weight="black" color={C.navy} style={{ margin: 0 }}>
                  {group}
                </Text>
                {NOTIFICATIONS.filter((n) => n.group === group).map((n) => (
                  <Row
                    as="label"
                    key={n.key}
                    gap={3}
                    align="flex-start"
                    style={{ cursor: "pointer", padding: "4px 0" }}
                  >
                    <input
                      type="checkbox"
                      checked={required.includes(n.key)}
                      onChange={() => flip(n.key)}
                    />
                    <Stack gap={0}>
                      <Text weight="semibold" color={C.navy}>
                        {n.label}
                      </Text>
                      <Text size="sm" color={C.sub}>
                        {n.desc}
                      </Text>
                    </Stack>
                  </Row>
                ))}
              </Stack>
            ))}
          </Stack>
          <Row justify="flex-end" style={{ marginTop: 16 }}>
            <Btn v="primary" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save required notifications"}
            </Btn>
          </Row>
        </>
      )}
    </Card>
  );
}
