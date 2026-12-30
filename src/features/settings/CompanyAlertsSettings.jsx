// src/features/settings/CompanyAlertsSettings.jsx
//
// Settings > Company Alerts, platform admins only: follow a company without joining it,
// choosing each notification. Personal to whoever is signed in (supabase/72 lets a
// platform admin touch only their own rows), and the same list whichever company they
// are in. Each tick saves as it is made. Choices live in platform_company_alerts.prefs
// (supabase/74); sending is notify-platform-followers.js, which also obeys each
// company's Settings → Automations switches, so a follower never hears what the company
// has switched off.
import { useEffect, useState } from "react";
import { BellRing, ChevronDown, ChevronRight } from "lucide-react";
import { supabase } from "@/shared/utils/supabase";
import { useNotify } from "@/shared/context/NotificationContext";
import { C } from "@/shared/utils/helpers";
import { FOLLOWABLE, NOTIFICATIONS } from "@/shared/utils/notificationCatalog";
import {
  Btn,
  Callout,
  Card,
  Muted,
  Row,
  SectionTitle,
  Stack,
  Text,
} from "@/shared/components/UIPrimitives";

const CHOICES = NOTIFICATIONS.filter((n) => FOLLOWABLE.includes(n.key));
const GROUPS = [...new Set(CHOICES.map((n) => n.group))];

const countOn = (prefs) => FOLLOWABLE.filter((k) => prefs?.[k] === true).length;

export default function CompanyAlertsSettings({ userId, t }) {
  const { showToast } = useNotify();
  const [companies, setCompanies] = useState(null); // null = loading
  const [prefsById, setPrefsById] = useState({});
  const [open, setOpen] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [savingId, setSavingId] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const [list, mine] = await Promise.all([
        supabase.rpc("admin_list_companies"),
        supabase.from("platform_company_alerts").select("company_id, prefs"),
      ]);
      if (!live) return;
      const error = list.error || mine.error;
      if (error) {
        setLoadError(error.message);
        return;
      }
      setPrefsById(Object.fromEntries((mine.data || []).map((r) => [r.company_id, r.prefs || {}])));
      setCompanies([...(list.data || [])].sort((a, b) => a.name.localeCompare(b.name)));
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  const save = async (companyId, next) => {
    setSavingId(companyId);
    const { error } = await supabase.from("platform_company_alerts").upsert(
      {
        user_id: userId,
        company_id: companyId,
        prefs: next,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,company_id" },
    );
    setSavingId(null);
    if (error) {
      showToast(`${t.stCouldNotSave} ${error.message}`, "error");
      return;
    }
    setPrefsById((p) => ({ ...p, [companyId]: next }));
  };

  const flip = (companyId, key) => {
    const cur = prefsById[companyId] || {};
    const next = { ...cur };
    if (cur[key] === true) delete next[key];
    else next[key] = true;
    save(companyId, next);
  };

  const setAll = (companyId, on) =>
    save(companyId, on ? Object.fromEntries(FOLLOWABLE.map((k) => [k, true])) : {});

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
        companies.map((co, idx) => {
          const prefs = prefsById[co.id] || {};
          const isOpen = open === co.id;
          const n = countOn(prefs);
          return (
            <Stack
              key={co.id}
              gap={2}
              style={{ padding: "12px 0", borderTop: idx === 0 ? "none" : `1px solid ${C.bd}` }}
            >
              <Row
                as="button"
                type="button"
                gap={3}
                justify="space-between"
                onClick={() => setOpen(isOpen ? null : co.id)}
                aria-expanded={isOpen}
                style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }}
              >
                <Row gap={2} style={{ minWidth: 0 }}>
                  {isOpen ? (
                    <ChevronDown size={16} color={C.sub} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={16} color={C.sub} aria-hidden="true" />
                  )}
                  <Text size="base" weight="bold" color={C.navy}>
                    {co.name}
                  </Text>
                </Row>
                <Text size="sm" color={n ? C.gr : C.sub}>
                  {n ? `${n} of ${FOLLOWABLE.length} followed` : t.stCompanyAlertsNone}
                </Text>
              </Row>

              {isOpen && (
                <Stack
                  gap={3}
                  style={{
                    paddingLeft: 24,
                    opacity: savingId === co.id ? 0.5 : 1,
                    pointerEvents: savingId ? "none" : "auto",
                  }}
                >
                  <Row gap={2}>
                    <Btn v="ghost" sz="sm" onClick={() => setAll(co.id, true)}>
                      All on
                    </Btn>
                    <Btn v="ghost" sz="sm" onClick={() => setAll(co.id, false)}>
                      All off
                    </Btn>
                  </Row>
                  {GROUPS.map((group) => (
                    <Stack key={group} gap={1}>
                      <Text as="h4" size="sm" weight="black" color={C.navy} style={{ margin: 0 }}>
                        {group}
                      </Text>
                      {CHOICES.filter((c) => c.group === group).map((c) => (
                        <Row as="label" key={c.key} gap={3} style={{ cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={prefs[c.key] === true}
                            onChange={() => flip(co.id, c.key)}
                          />
                          <Text color={C.navy}>{c.label}</Text>
                        </Row>
                      ))}
                    </Stack>
                  ))}
                </Stack>
              )}
            </Stack>
          );
        })
      )}
    </Card>
  );
}
