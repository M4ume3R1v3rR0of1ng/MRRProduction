// src/features/users/NotificationSwitchesModal.jsx
//
// Settings → Users → Notifications: an admin turns each notification on or off for one
// person, required ones included. Stored in notification_prefs (supabase/70), whose RLS
// lets only an admin write another person's row; people change their own through
// set_my_notification_prefs (supabase/73) on the Profile page.
//
// Only the switches that differ from the default are saved (serializeNotificationPrefs),
// so a notification added later reaches this person at its default instead of being
// silently off.

import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { supabase } from "@/shared/utils/supabase";
import { C } from "@/shared/utils/helpers";
import {
  NOTIFICATIONS,
  resolveNotificationPrefs,
  serializeNotificationPrefs,
} from "@/shared/utils/notificationCatalog";
import { Btn, Modal, Row, Stack, Text, Callout } from "@/shared/components/UIPrimitives";

const GROUPS = [...new Set(NOTIFICATIONS.map((n) => n.group))];

export default function NotificationSwitchesModal({
  person,
  companyId,
  savedBy,
  onClose,
  onSaved,
}) {
  // null until the saved row is read. person.notify is what the app loaded at sign-in;
  // the person may have changed their own on their Profile since, and saving from that
  // stale copy would quietly undo it.
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    supabase
      .from("notification_prefs")
      .select("prefs")
      .eq("company_id", companyId)
      .eq("user_id", person.id)
      .maybeSingle()
      .then(({ data, error: err }) => {
        if (!live) return;
        if (err) setError(`Could not load the current switches: ${err.message}`);
        else setForm(resolveNotificationPrefs(data?.prefs || {}));
      });
    return () => {
      live = false;
    };
  }, [companyId, person.id]);

  const name = person?.full_name || person?.name || person?.email || "this person";
  const flip = (key) => setForm((f) => ({ ...f, [key]: !f[key] }));
  const setAll = (on) => setForm(Object.fromEntries(NOTIFICATIONS.map((n) => [n.key, on])));

  const save = async () => {
    setSaving(true);
    setError("");
    const prefs = serializeNotificationPrefs(form);
    const { error: err } = await supabase.from("notification_prefs").upsert(
      {
        user_id: person.id,
        prefs,
        updated_at: new Date().toISOString(),
        updated_by: savedBy || null,
      },
      { onConflict: "company_id,user_id" },
    );
    setSaving(false);
    if (err) {
      setError(`Not saved: ${err.message}`);
      return;
    }
    onSaved(prefs);
  };

  return (
    <Modal title={`Notifications — ${name}`} onClose={onClose}>
      <Callout tone="info" bordered icon={Bell} size="sm" style={{ marginBottom: 14 }}>
        Turning one off here stops it for <strong>{name}</strong> only, on email, phone and
        A.N.V.I.L. alike. {name} can also change their own on their Profile page, except the ones
        required in Settings → Automations. A notification switched off for the whole company there
        reaches nobody, whatever is set here.
      </Callout>

      {form === null ? (
        !error && (
          <Text size="base" color={C.sub}>
            Loading…
          </Text>
        )
      ) : (
        <>
          <Row gap={2} justify="flex-end" style={{ marginBottom: 10 }}>
            <Btn v="ghost" sz="sm" onClick={() => setAll(true)}>
              All on
            </Btn>
            <Btn v="ghost" sz="sm" onClick={() => setAll(false)}>
              All off
            </Btn>
          </Row>

          <Stack gap={4} style={{ maxHeight: 420, overflowY: "auto", paddingRight: 4 }}>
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
                    <input type="checkbox" checked={!!form[n.key]} onChange={() => flip(n.key)} />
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
        </>
      )}

      {error && (
        <Callout tone="danger" size="sm" style={{ marginTop: 12 }}>
          {error}
        </Callout>
      )}

      <Row gap={2} justify="flex-end" style={{ marginTop: 16 }}>
        <Btn v="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Btn>
        <Btn v="primary" onClick={save} disabled={saving || form === null}>
          {saving ? "Saving…" : "Save"}
        </Btn>
      </Row>
    </Modal>
  );
}
