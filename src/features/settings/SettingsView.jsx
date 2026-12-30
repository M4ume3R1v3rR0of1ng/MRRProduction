// src/features/settings/SettingsView.jsx
import { useState } from "react";
import {
  Lock,
  Bell,
  BellRing,
  Link2,
  Building2,
  Factory,
  Info,
  Image as ImageIcon,
  Plus,
  MapPin,
  Mail,
  FolderOpen,
  Search,
  Trash2,
  Save,
  Loader2,
  AlertTriangle,
  Sparkles,
  Smartphone,
  Undo2,
} from "lucide-react";
import { supabase, getAccessToken } from "@/shared/utils/supabase";
import { C, HEX, compressImg } from "@/shared/utils/helpers";
import {
  PERM_DEFS,
  PERM_GROUPS,
  ROLE_COLS,
  DEFAULT_ROLE_PERMS,
} from "@/shared/database/permissions";
import {
  Btn,
  Fld,
  Inp,
  Sel,
  Toggle,
  StatusDot,
  CardGrid,
  Row,
  Stack,
  Text,
  Eyebrow,
  Card,
  SectionTitle as BaseSectionTitle,
  Callout,
  Bdg,
  Divider,
  TextBtn,
  Tabs,
  Grid,
} from "@/shared/components/UIPrimitives";
import { translations } from "@/shared/utils/translations";
import { useMediaQuery, PHONE_QUERY } from "@/shared/utils/useMediaQuery";
import { useNotify } from "@/shared/context/NotificationContext";
// ── IMPORT ADDED ──────────────────────────────────────────────────────────
// accuLynxSync.js lives in features/jobs/ (its primary domain) — settings only
// reads its config/test-connection helpers, so this stays a cross-feature @/ import.
import { fetchAccuLynxJob, fetchAccuLynxDocumentFolders } from "@/features/jobs/accuLynxSync";
import { US_STATES, stateByCode } from "./salesTax";
import RequiredNotificationsCard from "./RequiredNotificationsCard";
import CompanyAlertsSettings from "./CompanyAlertsSettings";
import AnvilProSettings from "./AnvilProSettings";
import WeatherLocationSettings from "./WeatherLocationSettings";
import PushStatusCard from "./PushStatusCard";
import {
  AUTOMATION_GROUPS,
  automationsForGroup,
  mergePrefs,
  serializePrefs,
  pushKey,
} from "@/shared/utils/automations";

// ── Design tokens ────────────────────────────────────────────────────────────
const T = {
  navy: C.barnwood,
  blue: C.slate,
  blueSoft: C.slateWash,
  blueRing: C.slateWash,
  slate: C.barnwood,
  slateL: C.sub,
  border: C.line,
  bg: C.subtle,
  // Was a literal #ffffff. That made every card in this view stay white in dark
  // mode while its text inverted to cream, which is how the permissions grid
  // ended up as pale-on-white. `white` is now the surface slot, so it follows
  // the theme; the name is kept because a dozen call sites use it.
  white: C.surface,
  // Chrome that stays dark in both themes, for the permission group headers.
  // T.navy cannot do this job: it maps to the ink token, which inverts.
  shell: C.shell,
  shellInk: C.shellInk,
  green: C.pasture,
  greenBg: C.pastureWash,
  greenBd: C.pastureWash,
  amber: C.warn,
  amberBg: C.warnWash,
  amberBd: C.warnWash,
  red: C.rust,
  redBg: C.rustWash,
  radius: "10px",
  radiusLg: "16px",
  shadow: "0 1px 3px rgba(0,0,0,0.07), 0 1px 2px rgba(0,0,0,0.04)",
  shadowMd: "0 4px 12px rgba(0,0,0,0.08)",
};

// ── Shared sub-components ────────────────────────────────────────────────────
// Thin wrappers over the shared primitives: every panel here carries the same
// title + blurb, status pill and notice, so they keep a local name.
const SectionTitle = ({ icon, title, subtitle }) => (
  <Stack gap={1} style={{ marginBottom: 20 }}>
    <BaseSectionTitle icon={icon} size="lg">
      {title}
    </BaseSectionTitle>
    {subtitle && (
      <Text as="p" size="base" color={T.slate} style={{ margin: 0, lineHeight: 1.6 }}>
        {subtitle}
      </Text>
    )}
  </Stack>
);

const StatusPill = ({ active, labelOn = "Active", labelOff = "Offline" }) => (
  <Bdg color={active ? "green" : "gray"}>
    <Row inline as="span" gap="5px">
      <StatusDot color={active ? T.green : T.slateL} size={7} />
      {active ? labelOn : labelOff}
    </Row>
  </Bdg>
);

const Alert = ({ children, type = "warning" }) => (
  <Callout
    tone={type === "info" ? "info" : "warn"}
    icon={type === "info" ? Info : AlertTriangle}
    size="base"
    weight="semibold"
    color={type === "info" ? T.blue : T.amber}
    style={{ marginBottom: 20 }}
  >
    {children}
  </Callout>
);

// ── Main component ───────────────────────────────────────────────────────────
export default function SettingsView({
  warehouses,
  setWarehouses,
  logos,
  setLogos,
  company,
  setCompany,
  jobNotifications = {},
  setJobNotifications,
  maintenanceNotifications = {},
  setMaintenanceNotifications,
  fleetNotifications = {},
  setFleetNotifications,
  chatNotifications = {},
  setChatNotifications,
  inventoryNotifications = {},
  setInventoryNotifications,
  rolePerms,
  setRolePerms,
  acculynxConfig,
  setAccuLynxConfig,
  currentUser,
  userPerms = {},
  lang = "en",
}) {
  const { showToast } = useNotify();
  const t = translations[lang] || translations.en;

  // This screen opens on settings_manage, which an admin can grant to any role.
  // Two of its six tabs stay admin-only on the server and always will:
  //
  //   Permissions — editing the matrix is the escalation that makes every other
  //                 restriction moot, since you could grant yourself the rest.
  //   CRM         — the AccuLynx API key is a credential for the company's whole
  //                 job history, not a piece of company config.
  //
  // Both are hidden rather than shown-and-failing. supabase/63 has the reasoning
  // and hands branding over; the rest of the tabs already worked for any member.
  const fullAdmin = currentUser?.role === "admin" || currentUser?.isPlatformAdmin === true;
  const [currentTab, setCurrentTab] = useState(fullAdmin ? "Permissions" : "Automations");
  // Phone: five role columns side by side do not fit, so the permissions panel
  // shows one role at a time, picked from a dropdown.
  const phone = useMediaQuery(PHONE_QUERY);
  const [phoneRole, setPhoneRole] = useState(() => ROLE_COLS?.[0]?.[0] || "");
  // Company display name + tax, stored in companies.branding via set_company_branding.
  // This is what the top bar, sidebar, and every PDF report read — so a tenant controls
  // how their name and tax line appear without touching code.
  const [brandForm, setBrandForm] = useState({
    displayName: company?.branding?.displayName || company?.name || "",
    tagline: company?.branding?.tagline || "",
    accent: company?.branding?.accent || HEX.amber,
    state: company?.branding?.state || "",
    taxRate: company?.branding?.taxRate != null ? String(company.branding.taxRate * 100) : "",
    taxLabel: company?.branding?.taxLabel || "",
  });
  const [savingBrand, setSavingBrand] = useState(false);

  // Automation rules, rendered straight off the shared registry in utils/automations.
  // Each group owns one settings row and saves independently, on the same upsert path as
  // acculynx_config / job_templates. Adding an automation to an EXISTING group is an
  // entry in the registry and nothing in this file changes; a whole new group also needs
  // its state wired in here, since that is where its settings row is read and written.
  const GROUP_STATE = {
    jobs: { stored: jobNotifications, apply: setJobNotifications },
    maintenance: { stored: maintenanceNotifications, apply: setMaintenanceNotifications },
    fleet: { stored: fleetNotifications, apply: setFleetNotifications },
    chat: { stored: chatNotifications, apply: setChatNotifications },
    inventory: { stored: inventoryNotifications, apply: setInventoryNotifications },
  };
  const [automationForm, setAutomationForm] = useState(() =>
    Object.fromEntries(
      AUTOMATION_GROUPS.map((g) => [g.id, mergePrefs(g.id, GROUP_STATE[g.id]?.stored)]),
    ),
  );
  // Which group is mid-save, so one Save button spins without freezing the others.
  const [savingGroup, setSavingGroup] = useState(null);

  const toggleAutomation = (groupId, key) =>
    setAutomationForm((p) => ({ ...p, [groupId]: { ...p[groupId], [key]: !p[groupId]?.[key] } }));

  const saveAutomations = async (group) => {
    setSavingGroup(group.id);
    try {
      const value = serializePrefs(group.id, automationForm[group.id]);
      const { error } = await supabase.from("settings").upsert(
        {
          key: group.settingsKey,
          value: JSON.stringify(value),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id,key" },
      );
      if (error) throw error;
      const apply = GROUP_STATE[group.id]?.apply;
      if (typeof apply === "function") apply(value);
      showToast(t.stNotifsSaved, "success");
    } catch (err) {
      showToast(`${t.stCouldNotSave} ${err.message}`, "error");
    } finally {
      setSavingGroup(null);
    }
  };

  // Picking a state fills in that state's base sales-tax rate (still editable below),
  // and refreshes the tax label when it's blank or a prior auto-generated state label
  // (so switching states updates "Ohio Sales Tax" but never clobbers a custom label).
  const applyState = (code) => {
    setBrandForm((f) => {
      const st = stateByCode(code);
      const next = { ...f, state: code };
      if (st) {
        next.taxRate = String(st.taxPct);
        if (!f.taxLabel.trim() || /sales tax$/i.test(f.taxLabel.trim())) {
          next.taxLabel = `${st.name} Sales Tax`;
        }
      }
      return next;
    });
  };

  const saveBranding = async () => {
    const name = brandForm.displayName.trim();
    if (!name) {
      showToast(t.stNameEmpty, "warning");
      return;
    }
    // Percent in the field, fraction in the DB. Blank = leave it to the 7% default.
    const pct = brandForm.taxRate.trim();
    let taxRate;
    if (pct !== "") {
      const n = parseFloat(pct);
      if (!Number.isFinite(n) || n < 0) {
        showToast(t.stTaxRateInvalid, "warning");
        return;
      }
      taxRate = n / 100;
    }
    const patch = { displayName: name, taxLabel: brandForm.taxLabel.trim() || null };
    if (taxRate !== undefined) patch.taxRate = taxRate;
    patch.state = brandForm.state || null;
    patch.tagline = brandForm.tagline.trim() || null;
    patch.accent = brandForm.accent || null;

    setSavingBrand(true);
    try {
      const { data, error } = await supabase.rpc("set_company_branding", { patch });
      if (error) throw error;
      // Reflect immediately everywhere that reads company.branding (top bar, PDFs).
      if (typeof setCompany === "function") {
        setCompany((prev) =>
          prev ? { ...prev, branding: data || { ...prev.branding, ...patch } } : prev,
        );
      }
      showToast(t.stCompanySaved, "success");
    } catch (err) {
      showToast(`${t.stCouldNotSave} ${err.message}`, "error");
    } finally {
      setSavingBrand(false);
    }
  };
  const [whForm, setWhForm] = useState({ name: "", location: "", code: "" });
  const [savingAx, setSavingAx] = useState(false);

  // ── TEST LOOKUP LOCAL STATE ADDED ─────────────────────────────────────────
  const [lookupPo, setLookupPo] = useState("");
  const [lookupResult, setLookupResult] = useState(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [docFolders, setDocFolders] = useState([]);
  const [loadingFolders, setLoadingFolders] = useState(false);

  const tabs = [
    ...(fullAdmin ? [{ id: "Permissions", label: t.stTabPermissions, icon: Lock }] : []),
    // "Automations" rather than "Notifications": email is the first thing this panel
    // switches on, not the only thing planned, and the rows already read as rules
    // rather than as a notification inbox.
    { id: "Automations", label: t.stTabAutomations, icon: Bell },
    // Platform admins only, and about them rather than the company being viewed.
    ...(currentUser?.isPlatformAdmin === true
      ? [{ id: "CompanyAlerts", label: t.stTabCompanyAlerts, icon: BellRing }]
      : []),
    { id: "AnvilPro", label: t.stTabAnvilPro, icon: Sparkles },
    // "CRM Integration" rather than "AccuLynx": AccuLynx is the first CRM we
    // connect to, not the only one planned. Naming the tab after the category
    // means adding Jobber or ServiceTitan later is a new section in this panel,
    // not a renamed tab and a broken bookmark.
    ...(fullAdmin ? [{ id: "CRM", label: t.stTabCrm, icon: Link2 }] : []),
    { id: "Branding", label: t.stTabBranding, icon: Building2 },
    { id: "Warehouses", label: t.stTabWarehouses, icon: Factory },
    { id: "System", label: t.stTabSystem, icon: Info },
  ];

  // ── Handlers ──────────────────────────────────────────────────────────────

  const handleAddWarehouse = async (e) => {
    e.preventDefault();
    if (!whForm.name.trim()) return;

    const code =
      whForm.code.trim().toUpperCase() || whForm.name.trim().substring(0, 3).toUpperCase();
    const newEntry = {
      id: "w_" + Math.random().toString(36).substr(2, 9),
      name: whForm.name.trim(),
      code,
      location: whForm.location.trim() || "N/A",
      active: true,
    };

    try {
      const { error } = await supabase.from("warehouses").insert([newEntry]);
      if (error) throw error;
      setWarehouses((prev) => [...prev, newEntry]);
      setWhForm({ name: "", location: "", code: "" });
      showToast(t.stWarehouseAdded, "success");
    } catch (err) {
      showToast(t.stWarehouseAddFail + " " + err.message, "error");
    }
  };

  const handleTogglePerm = async (targetRole, permKey) => {
    const current = rolePerms?.[targetRole] || {};
    const next = { ...current, [permKey]: !current[permKey] };

    try {
      // Keyed (company_id, role) — each company defines its own 'manager'.
      const { error } = await supabase
        .from("role_permissions")
        .upsert(
          { role: targetRole, permissions: next, updated_at: new Date().toISOString() },
          { onConflict: "company_id,role" },
        );
      if (error) throw error;
      setRolePerms((prev) => ({ ...prev, [targetRole]: next }));
    } catch (err) {
      showToast(`${t.stPermUpdateFail} ${err.message}`, "error");
    }
  };

  const handleResetRole = async (targetRole) => {
    const defaults = DEFAULT_ROLE_PERMS?.[targetRole] || {};
    if (!window.confirm(t.stResetRoleConfirm.replace("{role}", targetRole))) return;

    try {
      const { error } = await supabase
        .from("role_permissions")
        .upsert(
          { role: targetRole, permissions: defaults, updated_at: new Date().toISOString() },
          { onConflict: "company_id,role" },
        );
      if (error) throw error;
      setRolePerms((prev) => ({ ...prev, [targetRole]: defaults }));
      showToast(t.stRoleReset.replace("{role}", targetRole), "success");
    } catch (err) {
      showToast(`${t.stResetFail} ${err.message}`, "error");
    }
  };

  // BUG FIX #1 — API key moved to Authorization header, not query param
  const handleSaveAccuLynx = async (e) => {
    if (e) e.preventDefault();
    setSavingAx(true);

    try {
      // The API key is a SECRET and no longer lives in `settings` — every member of
      // the company can read that table. It goes on the company row via an RPC, into
      // a column the browser is not granted SELECT on, which is also where the
      // Netlify functions now read it from. Only the non-secret fields (proxy url,
      // etc.) stay in settings.
      const { apiKey, ...publicConfig } = acculynxConfig || {};

      if (apiKey) {
        const { error: keyError } = await supabase.rpc("set_company_integration", {
          k: "acculynxApiKey",
          v: apiKey,
        });
        if (keyError) {
          showToast(`${t.stAxKeySaveFail} ${keyError.message}`, "error");
          return;
        }
      }

      const { error } = await supabase.from("settings").upsert(
        {
          key: "acculynx_config",
          value: JSON.stringify(publicConfig),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id,key" },
      );

      if (error) {
        showToast(`${t.stAxSettingsSaveFail} ${error.message}`, "error");
        return;
      }

      // 2. Perform validation ping routine using the correct POST method rules
      try {
        const proxyRoute = acculynxConfig?.proxyUrl || "/.netlify/functions/acculynx-sync";
        const accessToken = await getAccessToken();

        const response = await fetch(proxyRoute, {
          method: "POST", // Changed from GET to POST
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "validate", // Tells your Netlify function to run the account handshake
            apiKey: acculynxConfig?.apiKey || "",
            accessToken,
          }),
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => `HTTP ${response.status}`);
          throw new Error(errText);
        }

        showToast(t.stAxSyncOk, "success");
      } catch (pingErr) {
        // The credentials above did save successfully — only the connection test failed.
        console.warn("Proxy handshake notification summary:", pingErr);
        showToast(`${t.stAxGatewayFail} ${pingErr.message || t.stNetworkTimeout}`, "warning");
      }
    } finally {
      setSavingAx(false);
    }
  };

  // AccuLynx requires a destination folder id on every document upload, and folder
  // ids are per-company, so this can only be filled in after the token is saved.
  const handleLoadFolders = async () => {
    setLoadingFolders(true);
    try {
      const folders = await fetchAccuLynxDocumentFolders(acculynxConfig);
      setDocFolders(folders);
      if (folders.length === 0) {
        showToast(`${t.stLoadFoldersFail} none found`, "warning");
      }
    } catch (err) {
      showToast(`${t.stLoadFoldersFail} ${err.message}`, "error");
    } finally {
      setLoadingFolders(false);
    }
  };

  // ── LOOKUP SUBMIT HANDLER ADDED ───────────────────────────────────────────
  const handleTestLookup = async () => {
    if (!lookupPo.trim()) return;
    setLookingUp(true);
    setLookupResult(null);
    try {
      const job = await fetchAccuLynxJob({ poNumber: lookupPo.trim() }, acculynxConfig);
      setLookupResult({ ok: true, job });
    } catch (err) {
      setLookupResult({ ok: false, error: err.message });
    } finally {
      setLookingUp(false);
    }
  };

  // BUG FIX #3 — upsert instead of update so first upload doesn't silently fail
  const handleLogoFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      await compressImg(
        file,
        400,
        0.85,
        async (base64Data) => {
          if (!base64Data) {
            showToast(t.stCompressFail, "error");
            return;
          }
          // The logo lives on the company row now, not in `settings`. The login screen
          // has to render it BEFORE anyone authenticates, and it reads it through
          // company_branding(slug) — an anon-safe lookup that can't be used to
          // enumerate the customer list the way an open SELECT on settings could.
          const { error } = await supabase.rpc("set_company_branding", {
            patch: { logo: base64Data },
          });
          if (error) throw error;
          if (typeof setLogos === "function") setLogos(base64Data);
          showToast(t.stLogoSaved, "success");
        },
        (msg) => showToast(msg, "error"),
      );
    } catch (err) {
      showToast(`${t.stLogoUploadFail} ${err.message}`, "error");
    } finally {
      e.target.value = "";
    }
  };

  // Clear the logo back to null on the company row (same merge RPC, same admin gate).
  // Reports, the sidebar, and the login screen all fall back to the default mark.
  const handleRemoveLogo = async () => {
    if (!window.confirm(t.stRemoveLogoConfirm)) return;
    try {
      const { error } = await supabase.rpc("set_company_branding", {
        patch: { logo: null },
      });
      if (error) throw error;
      if (typeof setLogos === "function") setLogos(null);
      showToast(t.stLogoRemoved, "success");
    } catch (err) {
      showToast(`${t.stLogoRemoveFail} ${err.message}`, "error");
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div>
      {/* Tab bar */}
      {/* Pinned on a phone so the tab bar stays reachable down a long panel. */}
      <Stack gap={0} className="sw-sticky-head" style={{ marginBottom: 20 }}>
        <Tabs
          tabs={tabs}
          value={currentTab}
          onChange={setCurrentTab}
          style={{ marginBottom: 0, borderBottomWidth: 1 }}
        />
      </Stack>

      {/* ── PANEL: Permissions ─────────────────────────────────────────── */}
      {/* Phone: one role at a time. Same toggles, same handlers as the desktop
          matrix below; only the layout differs. */}
      {fullAdmin && currentTab === "Permissions" && phone && (
        <Card pad="lg">
          <SectionTitle icon={Lock} title={t.stRolePerms} subtitle={t.stRolePermsDesc} />
          <Row gap={3} style={{ marginBottom: 12 }}>
            <Sel
              value={phoneRole}
              onChange={(e) => setPhoneRole(e.target.value)}
              aria-label={t.stRole || "Role"}
              style={{ flex: 1, width: "auto", fontWeight: "var(--weight-bold)" }}
            >
              {ROLE_COLS?.filter(Array.isArray).map(([roleKey, roleLabel]) => (
                <option key={roleKey} value={roleKey}>
                  {roleLabel}
                </option>
              ))}
            </Sel>
            <Btn v="outline" sz="sm" onClick={() => handleResetRole(phoneRole)}>
              <Undo2 size={13} aria-hidden="true" /> Reset
            </Btn>
          </Row>

          {PERM_GROUPS?.map(([groupTitle, groupKeys]) => (
            <Stack key={groupTitle} gap={0} style={{ marginBottom: 10 }}>
              <Eyebrow
                color={T.shellInk}
                style={{
                  background: T.shell,
                  padding: "6px 12px",
                  borderRadius: `${T.radius} ${T.radius} 0 0`,
                }}
              >
                {groupTitle}
              </Eyebrow>
              <Card
                variant="flat"
                pad="none"
                style={{
                  borderTop: "none",
                  borderRadius: `0 0 ${T.radius} ${T.radius}`,
                  overflow: "hidden",
                }}
              >
                {Array.isArray(groupKeys) &&
                  groupKeys.map((pKey, idx) => (
                    <Row
                      key={pKey}
                      gap={4}
                      justify="space-between"
                      style={{
                        padding: "10px 12px",
                        borderTop: idx === 0 ? "none" : `1px solid ${T.border}`,
                        background: T.white,
                      }}
                    >
                      <Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
                        <Text size="base" weight="semibold" color={T.navy}>
                          {PERM_DEFS[pKey]?.label || pKey}
                        </Text>
                        <Text size="xs" color={T.slateL} style={{ marginTop: 2 }}>
                          {PERM_DEFS[pKey]?.desc || ""}
                        </Text>
                      </Stack>
                      <Row gap={0} style={{ flexShrink: 0 }}>
                        <Toggle
                          on={!!rolePerms?.[phoneRole]?.[pKey]}
                          onChange={() => handleTogglePerm(phoneRole, pKey)}
                        />
                      </Row>
                    </Row>
                  ))}
              </Card>
            </Stack>
          ))}
        </Card>
      )}

      {fullAdmin && currentTab === "Permissions" && !phone && (
        <Card pad="lg">
          <SectionTitle icon={Lock} title={t.stRolePerms} subtitle={t.stRolePermsDesc} />
          <div className="sw-table-scroll">
            {/* 860px keeps the five role columns readable; phones get the
                one-role-at-a-time panel above instead of this matrix. */}
            <Stack gap={0} style={{ minWidth: 860 }}>
              {/* Header row */}
              <Callout
                bordered
                pad="var(--space-4) var(--space-7)"
                style={{ borderRadius: T.radius, marginBottom: 8 }}
              >
                <Row gap={0}>
                  <Eyebrow style={{ width: "36%" }}>{t.stPermission}</Eyebrow>
                  <Row gap={0} align="stretch" style={{ width: "64%" }}>
                    {/* BUG FIX #5 — guard on roleArray before destructuring */}
                    {ROLE_COLS?.map((roleArray) => {
                      if (!Array.isArray(roleArray)) return null;
                      const [roleKey, roleLabel] = roleArray;
                      return (
                        <Stack
                          key={roleKey}
                          gap={0}
                          align="center"
                          style={{ width: "20%", textAlign: "center" }}
                        >
                          <Eyebrow color={T.navy} style={{ letterSpacing: "0.4px" }}>
                            {roleLabel}
                          </Eyebrow>
                          <TextBtn
                            color={T.blue}
                            size="xs"
                            weight="semibold"
                            onClick={() => handleResetRole(roleKey)}
                            style={{ marginTop: 3 }}
                          >
                            <Undo2 size={11} aria-hidden="true" style={{ verticalAlign: "-1px" }} />{" "}
                            Reset
                          </TextBtn>
                        </Stack>
                      );
                    })}
                  </Row>
                </Row>
              </Callout>

              {/* Permission rows */}
              {PERM_GROUPS?.map(([groupTitle, groupKeys]) => (
                <Stack key={groupTitle} gap={0} style={{ marginBottom: 10 }}>
                  <Eyebrow
                    color={T.shellInk}
                    style={{
                      background: T.shell,
                      padding: "8px 16px",
                      borderRadius: `${T.radius} ${T.radius} 0 0`,
                    }}
                  >
                    {groupTitle}
                  </Eyebrow>

                  <Card
                    variant="flat"
                    pad="none"
                    style={{
                      borderTop: "none",
                      borderRadius: `0 0 ${T.radius} ${T.radius}`,
                      overflow: "hidden",
                    }}
                  >
                    {Array.isArray(groupKeys) &&
                      groupKeys.map((pKey, idx) => (
                        <Row
                          key={pKey}
                          gap={0}
                          style={{
                            padding: "13px 16px",
                            borderTop: idx === 0 ? "none" : `1px solid ${T.border}`,
                            background: T.white,
                          }}
                        >
                          <Stack gap={0} style={{ width: "36%", paddingRight: 16 }}>
                            <Text size="base" weight="semibold" color={T.navy}>
                              {PERM_DEFS[pKey]?.label || pKey}
                            </Text>
                            <Text size="xs" color={T.slateL} style={{ marginTop: 2 }}>
                              {PERM_DEFS[pKey]?.desc || ""}
                            </Text>
                          </Stack>
                          <Row gap={0} align="stretch" style={{ width: "64%" }}>
                            {ROLE_COLS?.map((roleArray) => {
                              if (!Array.isArray(roleArray)) return null;
                              const [roleKey] = roleArray;
                              return (
                                <Row
                                  key={roleKey}
                                  gap={0}
                                  align="stretch"
                                  justify="center"
                                  style={{ width: "20%" }}
                                >
                                  <Toggle
                                    on={!!rolePerms?.[roleKey]?.[pKey]}
                                    onChange={() => handleTogglePerm(roleKey, pKey)}
                                  />
                                </Row>
                              );
                            })}
                          </Row>
                        </Row>
                      ))}
                  </Card>
                </Stack>
              ))}
            </Stack>
          </div>
        </Card>
      )}

      {/* ── PANEL: Automations ────────────────────────────────────────── */}
      {currentTab === "Automations" && (
        <>
          <PushStatusCard t={t} />
          {AUTOMATION_GROUPS.map((group) => (
            <Card pad="lg" key={group.id} style={{ marginBottom: 20 }}>
              <SectionTitle
                icon={group.icon}
                title={`${group.label} ${t.stAutomationsTitle}`}
                subtitle={group.blurb}
              />
              <Card
                variant="flat"
                pad="none"
                style={{ borderRadius: T.radius, overflow: "hidden", marginTop: 8 }}
              >
                {automationsForGroup(group.id).map((row, idx) => (
                  <Row
                    key={row.key}
                    gap={4}
                    justify="space-between"
                    style={{
                      padding: "14px 16px",
                      borderTop: idx === 0 ? "none" : `1px solid ${T.border}`,
                      background: T.white,
                    }}
                  >
                    <Stack gap={0} style={{ minWidth: 0 }}>
                      <Text size="base" weight="bold" color={T.navy || T.slate}>
                        {row.label}
                      </Text>
                      <Text size="sm" color={T.slateL}>
                        {row.desc}
                      </Text>
                      <Row
                        gap={1}
                        style={{ fontSize: "var(--text-xs)", color: T.slateL, marginTop: 4 }}
                      >
                        <Mail size={11} aria-hidden="true" /> {t.stAutomationSendsTo}{" "}
                        <strong>{row.recipient}</strong>
                      </Row>
                    </Stack>
                    {/* Two switches per automation: email, and phone push to the
                        Steadwerk iPhone app. Push only reaches people who installed
                        the app and allowed notifications. */}
                    <Row gap={4} style={{ flexShrink: 0 }}>
                      {[
                        { key: row.key, label: t.stChannelEmail, Icon: Mail },
                        { key: pushKey(row.key), label: t.stChannelPush, Icon: Smartphone },
                      ].map(({ key, label, Icon }) => (
                        <Stack key={key} gap={1} align="center">
                          <Row
                            gap="3px"
                            style={{
                              fontSize: "var(--text-2xs)",
                              color: T.slateL,
                              fontWeight: 700,
                            }}
                          >
                            <Icon size={10} aria-hidden="true" /> {label}
                          </Row>
                          <Toggle
                            on={!!automationForm[group.id]?.[key]}
                            onChange={() => toggleAutomation(group.id, key)}
                          />
                        </Stack>
                      ))}
                    </Row>
                  </Row>
                ))}
              </Card>
              <Row gap={0} align="stretch" justify="flex-end" style={{ marginTop: 16 }}>
                <Btn
                  v="primary"
                  onClick={() => saveAutomations(group)}
                  disabled={savingGroup === group.id}
                >
                  {savingGroup === group.id ? "Saving…" : t.stSaveAutomations}
                </Btn>
              </Row>
            </Card>
          ))}
          <Text size="xs" color={T.slateL} style={{ marginTop: 4 }}>
            {t.stAutomationsFootnote}
          </Text>
          {/* Admins only: supabase/73 lets only memberships.role = admin write it. */}
          {currentUser?.role === "admin" && (
            <RequiredNotificationsCard
              companyId={currentUser?.companyId}
              userId={currentUser?.id}
            />
          )}
        </>
      )}

      {/* ── PANEL: Company Alerts (platform admins) ───────────────────── */}
      {currentUser?.isPlatformAdmin === true && currentTab === "CompanyAlerts" && (
        <CompanyAlertsSettings userId={currentUser.id} t={t} />
      )}

      {/* ── PANEL: CRM Integration ─────────────────────────────────────── */}
      {fullAdmin && currentTab === "CRM" && (
        <Card pad="lg">
          <Row gap={5} align="flex-start" justify="space-between" wrap style={{ marginBottom: 20 }}>
            <SectionTitle icon={Link2} title={t.stAxIntegration} subtitle={t.stSyncUploadDesc} />
            {/* Status pill updated to seamlessly allow headless environment configurations */}
            <StatusPill
              active={!!(acculynxConfig?.enabled && acculynxConfig?.proxyUrl)}
              labelOn={t.stConnected}
              labelOff={t.stNotConfigured}
            />
          </Row>

          <Alert type="warning">
            API tokens are sent through your proxy server — never directly from the browser.
          </Alert>

          <form onSubmit={handleSaveAccuLynx}>
            <Grid gap={7} style={{ marginBottom: 20 }}>
              <Fld label={t.stApiToken}>
                <Inp
                  type="password"
                  value={acculynxConfig?.apiKey || ""}
                  onChange={(e) => setAccuLynxConfig((p) => ({ ...p, apiKey: e.target.value }))}
                  placeholder={t.stApiTokenPlaceholder}
                />
              </Fld>
              <Fld label={t.stProxyUrl}>
                <Inp
                  type="text"
                  value={acculynxConfig?.proxyUrl || ""}
                  onChange={(e) => setAccuLynxConfig((p) => ({ ...p, proxyUrl: e.target.value }))}
                  placeholder="/.netlify/functions/acculynx-sync"
                />
              </Fld>
            </Grid>

            <Callout
              bordered
              pad="var(--space-7) var(--space-8)"
              style={{ borderRadius: T.radius, marginBottom: 24 }}
            >
              <Row gap={10} align="stretch" wrap>
                <Row as="label" gap={5} style={{ cursor: "pointer" }}>
                  <Toggle
                    on={!!acculynxConfig?.enabled}
                    onChange={() => setAccuLynxConfig((p) => ({ ...p, enabled: !p.enabled }))}
                  />
                  <div>
                    <Text size="base" weight="bold" color={T.navy}>
                      {t.stEnableIntegration}
                    </Text>
                    <Text size="xs" color={T.slateL} style={{ marginTop: 1 }}>
                      {t.stEnableIntegrationDesc}
                    </Text>
                  </div>
                </Row>
                <Row as="label" gap={5} style={{ cursor: "pointer" }}>
                  <Toggle
                    on={!!acculynxConfig?.autoSync}
                    onChange={() => setAccuLynxConfig((p) => ({ ...p, autoSync: !p.autoSync }))}
                  />
                  <div>
                    <Text size="base" weight="bold" color={T.navy}>
                      {t.stAutoSync}
                    </Text>
                    <Text size="xs" color={T.slateL} style={{ marginTop: 1 }}>
                      {t.stAutoSyncDesc}
                    </Text>
                  </div>
                </Row>
              </Row>
            </Callout>

            {acculynxConfig?.enabled && (
              <Stack gap={0} style={{ marginBottom: 24 }}>
                <Fld label={t.stDocFolder}>
                  <Row>
                    <Sel
                      value={acculynxConfig?.documentFolderId || ""}
                      onChange={(e) => {
                        const id = e.target.value;
                        // Store the name alongside the id purely so the picker can label
                        // the saved folder before the list has been fetched again.
                        const name = docFolders.find((f) => f.id === id)?.name || "";
                        setAccuLynxConfig((p) => ({
                          ...p,
                          documentFolderId: id,
                          documentFolderName: name,
                        }));
                      }}
                      style={{ flex: 1 }}
                    >
                      <option value="">{t.stDocFolderNone}</option>
                      {/* A previously saved folder still shows while the list is unloaded,
                          so opening Settings can't silently blank an existing choice. */}
                      {docFolders.length === 0 && acculynxConfig?.documentFolderId && (
                        <option value={acculynxConfig.documentFolderId}>
                          {acculynxConfig.documentFolderName || acculynxConfig.documentFolderId}
                        </option>
                      )}
                      {docFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </Sel>
                    <Btn
                      v="ghost"
                      type="button"
                      onClick={handleLoadFolders}
                      disabled={loadingFolders}
                    >
                      {loadingFolders ? (
                        <Loader2
                          size={14}
                          style={{ animation: "mrr-spin 0.7s linear infinite" }}
                          aria-hidden="true"
                        />
                      ) : (
                        <>
                          <FolderOpen size={14} aria-hidden="true" /> {t.stLoadFolders}
                        </>
                      )}
                    </Btn>
                  </Row>
                </Fld>
                <Text size="xs" color={T.slateL} style={{ marginTop: 6 }}>
                  {t.stDocFolderHint}
                </Text>
              </Stack>
            )}

            <Row gap={0} justify="flex-end">
              <Btn v="primary" type="submit" disabled={savingAx}>
                {savingAx ? (
                  <>
                    <Loader2
                      size={14}
                      style={{ animation: "mrr-spin 0.7s linear infinite" }}
                      aria-hidden="true"
                    />{" "}
                    Saving…
                  </>
                ) : (
                  <>
                    <Save size={14} aria-hidden="true" /> Save & Test Connection
                  </>
                )}
              </Btn>
            </Row>
          </form>

          {/* ── TEST JOB LOOKUP SECTION ADDED ───────────────────────────────── */}
          <Divider style={{ margin: "24px 0 20px" }} />
          <Text size="base" weight="bold" color={T.navy} style={{ marginBottom: 10 }}>
            {t.stTestLookup}
          </Text>
          <Row align="stretch">
            <Inp
              value={lookupPo}
              onChange={(e) => setLookupPo(e.target.value)}
              placeholder={t.stPoPlaceholder}
            />
            <Btn type="button" onClick={handleTestLookup} disabled={lookingUp}>
              {lookingUp ? (
                <Loader2
                  size={14}
                  style={{ animation: "mrr-spin 0.7s linear infinite" }}
                  aria-hidden="true"
                />
              ) : (
                <>
                  <Search size={14} aria-hidden="true" /> Lookup
                </>
              )}
            </Btn>
          </Row>
          {lookupResult && (
            <Alert type={lookupResult.ok ? "info" : "warning"}>
              {lookupResult.ok
                ? `Found job: ${lookupResult.job?.jobNumber || lookupResult.job?.id}`
                : `Lookup failed: ${lookupResult.error}`}
            </Alert>
          )}
        </Card>
      )}

      {/* ── PANEL: Branding ────────────────────────────────────────────── */}
      {currentTab === "Branding" && (
        <Card pad="lg">
          <SectionTitle
            icon={Building2}
            title={t.stCompanyDetails}
            subtitle={t.stCompanyDetailsDesc}
          />

          <CardGrid
            minWidth={200}
            fit
            gap="var(--space-4)"
            style={{ paddingTop: 12, marginBottom: 8 }}
          >
            <Fld label={t.stCompanyName} hint={t.stCompanyNameHint}>
              <Inp
                value={brandForm.displayName}
                onChange={(e) => setBrandForm({ ...brandForm, displayName: e.target.value })}
                placeholder={t.stCompanyNamePlaceholder}
                disabled={savingBrand}
              />
            </Fld>
            <Fld label={t.stTagline} hint={t.stTaglineHint}>
              <Inp
                value={brandForm.tagline}
                onChange={(e) => setBrandForm({ ...brandForm, tagline: e.target.value })}
                placeholder={t.stTaglinePlaceholder}
                disabled={savingBrand}
              />
            </Fld>
            <Fld label={t.stAccentColor} hint={t.stAccentColorHint}>
              <Row gap={4}>
                <input
                  type="color"
                  value={brandForm.accent || HEX.amber}
                  onChange={(e) => setBrandForm({ ...brandForm, accent: e.target.value })}
                  disabled={savingBrand}
                  aria-label={t.stAccentAria}
                  style={{
                    width: 48,
                    height: 38,
                    border: `1.5px solid ${T.border}`,
                    borderRadius: T.radius,
                    background: "none",
                    cursor: "pointer",
                    padding: 2,
                  }}
                />
                <Text as="code" size="sm" color={T.slateL}>
                  {(brandForm.accent || HEX.amber).toUpperCase()}
                </Text>
                {(brandForm.accent || "").toLowerCase() !== HEX.amber.toLowerCase() && (
                  <TextBtn
                    type="button"
                    color={T.blue}
                    size="sm"
                    onClick={() => setBrandForm({ ...brandForm, accent: HEX.amber })}
                    disabled={savingBrand}
                  >
                    {t.stReset}
                  </TextBtn>
                )}
              </Row>
            </Fld>
            <Fld label={t.stState} hint={t.stStateHint}>
              <Sel
                value={brandForm.state}
                onChange={(e) => applyState(e.target.value)}
                disabled={savingBrand}
              >
                <option value="">{t.stSelectState}</option>
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </Sel>
            </Fld>
            <Fld
              label={t.stTaxRate}
              hint="Auto-filled from your state, or set it by hand. Local county/city tax may add on top. Leave blank for 7%."
            >
              <Inp
                type="number"
                step="0.01"
                value={brandForm.taxRate}
                onChange={(e) => setBrandForm({ ...brandForm, taxRate: e.target.value })}
                placeholder="7"
                disabled={savingBrand}
              />
            </Fld>
            <Fld label={t.stTaxLabel} hint={t.stTaxLabelHint}>
              <Inp
                value={brandForm.taxLabel}
                onChange={(e) => setBrandForm({ ...brandForm, taxLabel: e.target.value })}
                placeholder={t.stSalesTax}
                disabled={savingBrand}
              />
            </Fld>
          </CardGrid>
          <Row gap={0} align="stretch" justify="flex-end" style={{ marginBottom: 24 }}>
            <Btn v="primary" onClick={saveBranding} disabled={savingBrand}>
              {savingBrand ? t.stSavingBrand : t.stSaveCompanyDetails}
            </Btn>
          </Row>

          <SectionTitle icon={ImageIcon} title={t.stCompanyLogo} subtitle={t.stCompanyLogoDesc} />

          <Stack gap={0} align="center" style={{ paddingTop: 12 }}>
            {logos && (
              <Callout bordered pad={5} style={{ borderRadius: T.radius, marginBottom: 20 }}>
                <img
                  src={logos}
                  alt={t.stCurrentLogo}
                  style={{ maxHeight: 80, maxWidth: 240, display: "block", objectFit: "contain" }}
                />
              </Callout>
            )}

            <label
              style={{
                border: `2px dashed ${T.blueRing}`,
                borderRadius: T.radiusLg,
                padding: "48px 40px",
                textAlign: "center",
                background: T.blueSoft,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "var(--space-3)",
                cursor: "pointer",
                width: "100%",
                maxWidth: 360,
                transition: "background 0.15s ease",
              }}
            >
              <ImageIcon size={26} color={T.blue} strokeWidth={1.5} aria-hidden="true" />
              <Text size="md" weight="bold" color={T.blue}>
                {logos ? t.stReplaceLogo : t.stUploadLogo}
              </Text>
              <Text size="sm" color={T.slateL}>
                {t.stLogoFormats}
              </Text>
              <input type="file" accept="image/*" onChange={handleLogoFileChange} hidden />
            </label>

            {logos && (
              <Btn v="danger" sz="sm" onClick={handleRemoveLogo} style={{ marginTop: 14 }}>
                <Trash2 size={13} aria-hidden="true" /> Remove logo
              </Btn>
            )}
          </Stack>
        </Card>
      )}

      {/* ── PANEL: Warehouses ──────────────────────────────────────────── */}
      {currentTab === "Warehouses" && (
        <Card pad="lg">
          <SectionTitle icon={Factory} title={t.stWarehouses} subtitle={t.stWarehousesDesc} />

          {/* BUG FIX #4 — added success toast in handleAddWarehouse above */}
          <Callout
            as="form"
            onSubmit={handleAddWarehouse}
            bordered
            pad="var(--space-7) var(--space-8)"
            style={{ borderRadius: T.radius, marginBottom: 20 }}
          >
            <Row gap={5} align="flex-end" wrap>
              <Fld label={t.stFacilityName} style={{ flex: 2, minWidth: 180 }}>
                <Inp
                  value={whForm.name}
                  onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                  placeholder={t.stFacilityPlaceholder}
                  required
                />
              </Fld>
              <Fld label={t.stCode} style={{ flex: 1, minWidth: 90 }}>
                <Inp
                  value={whForm.code}
                  onChange={(e) => setWhForm({ ...whForm, code: e.target.value })}
                  placeholder={t.stCodePlaceholder}
                />
              </Fld>
              <Fld label={t.stLocation} style={{ flex: 2, minWidth: 180 }}>
                <Inp
                  value={whForm.location}
                  onChange={(e) => setWhForm({ ...whForm, location: e.target.value })}
                  placeholder={t.stLocationPlaceholder}
                />
              </Fld>
              <Btn v="primary" type="submit" style={{ height: 38, marginBottom: 1 }}>
                <Plus size={14} aria-hidden="true" /> Add
              </Btn>
            </Row>
          </Callout>

          <Stack gap={3}>
            {warehouses?.length > 0 ? (
              warehouses.map((w) => (
                <Callout key={w.id} bordered pad="13px 18px" style={{ borderRadius: T.radius }}>
                  <Row justify="space-between">
                    <div>
                      <Row style={{ marginBottom: 3 }}>
                        <Text as="span" size="md" weight="bold" color={T.navy}>
                          {w.name}
                        </Text>
                        {w.code && <Bdg color="sky">{w.code}</Bdg>}
                      </Row>
                      <Row gap={1} style={{ fontSize: "var(--text-sm)", color: T.slateL }}>
                        <MapPin size={12} aria-hidden="true" /> {w.location || t.stNoAddress}
                      </Row>
                    </div>
                    <StatusPill
                      active={w.active}
                      labelOn={t.stOperational}
                      labelOff={t.stInactive}
                    />
                  </Row>
                </Callout>
              ))
            ) : (
              <Text
                as="p"
                size="base"
                color={T.slateL}
                style={{ margin: 0, fontStyle: "italic", textAlign: "center", padding: "32px 0" }}
              >
                {t.stNoWarehouses}
              </Text>
            )}
          </Stack>
        </Card>
      )}
      {currentTab === "Warehouses" && (
        <WeatherLocationSettings company={company} setCompany={setCompany} t={t} />
      )}

      {/* ── PANEL: System ──────────────────────────────────────────────── */}
      {currentTab === "AnvilPro" && (
        <AnvilProSettings
          canEditInventory={!!userPerms.inv_edit}
          companyId={currentUser?.companyId}
          t={t}
        />
      )}

      {currentTab === "System" && (
        <Card pad="lg">
          <SectionTitle icon={Info} title={t.stSystemInfo} />

          <CardGrid minWidth={220}>
            {[
              // The version string is a build identifier, and AccuLynx is a product
              // name, so neither is translated.
              { label: t.stInfoVersion, value: "WMS v5.0" },
              { label: t.stInfoStorage, value: t.stInfoStorageValue },
              { label: t.stInfoPhotos, value: t.stInfoPhotosValue },
              { label: t.stInfoPdfEngine, value: t.stInfoPdfEngineValue },
              {
                label: "AccuLynx",
                value:
                  acculynxConfig?.enabled && acculynxConfig?.proxyUrl
                    ? t.stInfoEnabled
                    : t.stInfoNotConfigured,
              },
              { label: t.stTabPermissions, value: t.stInfoPermsValue },
            ].map(({ label, value }) => (
              <Callout key={label} bordered pad="14px 16px" style={{ borderRadius: T.radius }}>
                <Eyebrow style={{ fontSize: "var(--text-2xs)", marginBottom: 5 }}>{label}</Eyebrow>
                <Text size="base" weight="bold" color={T.navy}>
                  {value}
                </Text>
              </Callout>
            ))}
          </CardGrid>
        </Card>
      )}
    </div>
  );
}
