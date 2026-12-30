// src/features/auth/ProfileView.jsx
import { useState, useEffect } from "react";
import { User, Shield, Bell, Mail, KeyRound, Lock } from "lucide-react";
import { supabase } from "@/shared/utils/supabase";
import { C } from "@/shared/utils/helpers";
import {
  Fld,
  Inp,
  Btn,
  Stack,
  Row,
  Text,
  Eyebrow,
  Card,
  Callout,
  Divider,
  Toggle,
} from "@/shared/components/UIPrimitives";
import {
  DEFAULT_REQUIRED,
  notificationsFor,
  requiredKeys,
  resolveNotificationPrefs,
  serializeNotificationPrefs,
  wantsNotification,
} from "@/shared/utils/notificationCatalog";
import { translations } from "@/shared/utils/translations";
import MfaPanel from "./MfaPanel";
import DeleteAccountPanel from "./DeleteAccountPanel";

export default function ProfileView({ user, perms, onUpdateUser, lang = "en" }) {
  const t = translations[lang] || translations.en;
  // Identity Info States
  const [name, setName] = useState(user.name || user.full_name || "");
  const [submittingProfile, setSubmittingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState({ text: "", isError: false });

  // Low Stock Routing Alert States
  const [alertPhone, setAlertPhone] = useState(user?.phone_number || "");
  // Each person switches their own (supabase/73), except the ones the company requires.
  const [myNotify, setMyNotify] = useState(null);
  const [required, setRequired] = useState(DEFAULT_REQUIRED);
  // The save function is missing until supabase/73 runs: show the switches, locked.
  const [notifyLocked, setNotifyLocked] = useState(false);
  const [savingKey, setSavingKey] = useState(null);
  const [notifyErr, setNotifyErr] = useState("");
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [alertMsg, setAlertMsg] = useState({ text: "", isError: false });

  // Access Credentials States
  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [submittingPass, setSubmittingPass] = useState(false);
  const [passMsg, setPassMsg] = useState({ text: "", isError: false });

  // Sync internal alerts values if user changes globally
  useEffect(() => {
    if (user) {
      setName(user.name || user.full_name || "");
      setAlertPhone(user.phone_number || "");
    }
  }, [user]);

  // A platform admin visiting a company holds no membership there, so it sends them
  // nothing and there is nothing to set (set_my_notification_prefs refuses).
  const visiting = user?.isVisiting === true;

  useEffect(() => {
    if (!user?.id || visiting) return;
    let live = true;
    // Server-side so it reads the ACTIVE company's row and its required list.
    supabase.rpc("my_notification_settings").then(({ data, error }) => {
      if (!live) return;
      // A failed read shows the defaults, which is also what the senders fall back to.
      setMyNotify(error ? {} : data?.prefs || {});
      setRequired(requiredKeys(error ? null : data?.required));
      setNotifyLocked(!!error);
    });
    return () => {
      live = false;
    };
  }, [user?.id, visiting]);

  // Flip one of my own switches and save straight away. The server ignores any required
  // key, so a stale required list here cannot unlock one.
  const flipNotification = async (key) => {
    const form = resolveNotificationPrefs(myNotify);
    form[key] = !form[key];
    setSavingKey(key);
    setNotifyErr("");
    const { data, error } = await supabase.rpc("set_my_notification_prefs", {
      p_prefs: serializeNotificationPrefs(form),
    });
    setSavingKey(null);
    if (error) {
      setNotifyErr((lang === "es" ? "No se guardó: " : "Not saved: ") + error.message);
      return;
    }
    setMyNotify(data || {});
  };

  // Action 1: Handle Profile Name Updates
  const handleProfileUpdate = async (e) => {
    e.preventDefault();
    setProfileMsg({ text: "", isError: false });
    if (!name.trim()) return setProfileMsg({ text: "Name cannot be empty.", isError: true });

    setSubmittingProfile(true);
    const { error: authError } = await supabase.auth.updateUser({
      data: { display_name: name.trim() },
    });

    if (authError) {
      setSubmittingProfile(false);
      return setProfileMsg({
        text: `Auth Error: ${authError.message}`,
        isError: true,
      });
    }

    const { error: dbError } = await supabase
      .from("profiles")
      .update({ full_name: name.trim() })
      .eq("id", user.id);

    setSubmittingProfile(false);

    if (dbError) {
      setProfileMsg({
        text: `Database Error: ${dbError.message}`,
        isError: true,
      });
    } else {
      setProfileMsg({ text: "Profile permanently saved!", isError: false });
      onUpdateUser({ ...user, name: name.trim(), full_name: name.trim() });
    }
  };

  // Action 2: Save the phone number. Notifications themselves are set by an admin.
  const saveNotificationPreferences = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setAlertMsg({ text: "", isError: false });
    setSavingAlerts(true);

    const { error } = await supabase
      .from("profiles")
      .update({ phone_number: alertPhone.trim() })
      .eq("id", user.id);

    setSavingAlerts(false);
    if (error) {
      return setAlertMsg({ text: `Could not save: ${error.message}`, isError: true });
    }
    onUpdateUser({ ...user, phone_number: alertPhone.trim() });
    setAlertMsg({ text: "Phone number saved.", isError: false });
  };

  // Action 3: Handle Security Password Modification Requests
  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setPassMsg({ text: "", isError: false });

    if (newPass.length < 8) {
      return setPassMsg({
        text: "New password must be at least 8 characters long.",
        isError: true,
      });
    }
    if (newPass !== confirmPass) {
      return setPassMsg({ text: "New passwords do not match.", isError: true });
    }

    setSubmittingPass(true);
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: user.email,
      password: currentPass,
    });

    if (verifyError) {
      setSubmittingPass(false);
      return setPassMsg({
        text: "Incorrect current password. Please try again.",
        isError: true,
      });
    }

    const { error: updateError } = await supabase.auth.updateUser({
      password: newPass,
    });
    setSubmittingPass(false);

    if (updateError) {
      setPassMsg({
        text: `System Error: ${updateError.message}`,
        isError: true,
      });
    } else {
      setPassMsg({ text: "Password updated successfully!", isError: false });
      setCurrentPass("");
      setNewPass("");
      setConfirmPass("");
    }
  };

  return (
    <Stack gap={8} style={{ maxWidth: 500, margin: "20px auto" }}>
      {/* CARD 1: Identity Profile Credentials */}
      <Card variant="raised" pad="lg">
        <Row
          as="h1"
          gap="9px"
          style={{
            margin: "0 0 6px",
            fontSize: "var(--text-2xl)",
            fontWeight: "var(--weight-black)",
            color: C.navy,
          }}
        >
          <User size={22} aria-hidden="true" /> Personal Profile
        </Row>
        <Text as="p" size="base" color={C.sub} style={{ margin: "0 0 20px" }}>
          {t.profIdentity}
        </Text>

        <form onSubmit={handleProfileUpdate}>
          <Fld label={t.profFullName}>
            <Inp type="text" value={name} onChange={(e) => setName(e.target.value)} required />
          </Fld>
          <Fld label={t.profEmail}>
            <Inp
              type="email"
              value={user.email}
              disabled
              style={{
                background: C.subtle,
                color: C.sub,
                cursor: "not-allowed",
              }}
            />
          </Fld>
          <Fld label={t.profPermLevel}>
            <Callout
              tone="gold"
              bordered
              icon={Shield}
              pad="sm"
              size="base"
              weight="bold"
              color={C.navy}
              style={{ borderWidth: 1, textTransform: "capitalize" }}
            >
              {user.role || "Employee"} Account
            </Callout>
          </Fld>
          {profileMsg.text && (
            <Callout
              tone={profileMsg.isError ? "danger" : "success"}
              size="base"
              weight="semibold"
              color={profileMsg.isError ? C.rd : C.gr}
              style={{ marginBottom: 16 }}
            >
              {profileMsg.text}
            </Callout>
          )}
          <Btn
            v="gold"
            type="submit"
            style={{ width: "100%", justifyContent: "center" }}
            disabled={submittingProfile}
          >
            {submittingProfile ? "Saving Changes..." : "Save Profile Details"}
          </Btn>
        </form>
      </Card>

      {/* CARD 2: Low Stock Dynamic Notification Toggles */}
      <Card variant="raised" pad="lg">
        <Row gap={4} style={{ marginBottom: 6 }}>
          <Bell size={22} color={C.navy} aria-hidden="true" />
          <Text as="h3" size="xl" weight="black" color={C.navy} style={{ margin: 0 }}>
            {lang === "es" ? "Notificaciones" : "Notifications"}
          </Text>
        </Row>
        <Text as="p" size="base" color={C.sub} style={{ margin: "0 0 20px 0" }}>
          {lang === "es"
            ? "Elija qué avisos recibe. Los marcados como obligatorios los decide su administrador."
            : "Choose which notifications you get. Ones marked required are set by your admin."}
        </Text>

        {/* The number is kept even though nothing texts it: OmniSearch matches
            on phone_number, so this is how you look a teammate up by their
            number. The hint says so, because a phone field sitting under an
            "alerts" heading otherwise still reads as "we will text you". */}
        <Fld label={t.profCellPhone} hint={t.profCellPhoneHint}>
          <Inp
            type="tel"
            value={alertPhone}
            onChange={(e) => setAlertPhone(e.target.value)}
            placeholder={t.profPhonePlaceholder}
          />
        </Fld>

        {/* ── NEW DYNAMIC READ-ONLY EMAIL ROUTING LABEL ── */}
        <Stack gap={0} style={{ marginBottom: 16 }}>
          <Eyebrow color={C.navy} style={{ fontWeight: "var(--weight-bold)", marginBottom: 6 }}>
            {t.profAlertEmail}
          </Eyebrow>
          <Callout
            bordered
            icon={Mail}
            size="base"
            color={C.sub}
            style={{ fontFamily: "monospace" }}
          >
            {user?.email || "No email associated with this profile"}
          </Callout>
        </Stack>

        {/* ── NOTIFICATION ROUTING TOGGLES ── */}
        <Stack style={{ marginBottom: 20 }}>
          {/* The "text me alerts" toggle was removed here, deliberately.
              Nothing in the app has ever sent an SMS: dispatchSMSAlert was never
              called from anywhere, and the Supabase Edge Function it targeted
              ("send-sms") does not exist. So this checkbox collected a phone
              number and an explicit consent for a service that could not run,
              and reported success for it.
              Sending business SMS in the US also needs A2P 10DLC registration
              before the first message, so this is a project rather than a
              missing function call. Put the toggle back when that exists. */}
          {visiting ? (
            <Callout tone="info" bordered icon={Bell} size="sm">
              {lang === "es"
                ? `Está visitando ${user.companyName || "esta empresa"} como administrador de la plataforma, sin ser miembro, así que no recibe sus avisos y no hay nada que ajustar aquí. Los avisos de cada miembro se ajustan en Configuración → Usuarios → Notificaciones.`
                : `You are visiting ${user.companyName || "this company"} as a platform admin, not as a member, so you get none of its notifications and there is nothing to set here. Set a member's notifications under Settings → Users → Notifications.`}
            </Callout>
          ) : myNotify === null ? (
            <Text size="base" color={C.sub}>
              Loading…
            </Text>
          ) : (
            <Stack gap={1}>
              {notificationsFor(user, perms).map((n) => {
                const on = wantsNotification(myNotify, n.key);
                const isRequired = required.includes(n.key);
                return (
                  <Row
                    key={n.key}
                    gap={3}
                    align="flex-start"
                    justify="space-between"
                    style={{ padding: "6px 0" }}
                  >
                    <Stack gap={0}>
                      <Text weight="semibold" color={C.navy}>
                        {n.label}
                      </Text>
                      <Text size="sm" color={C.sub}>
                        {n.desc}
                      </Text>
                    </Stack>
                    {isRequired || notifyLocked ? (
                      <Row gap={1} style={{ flexShrink: 0 }} title={isRequired ? "Required" : ""}>
                        <Lock size={12} color={C.sub} aria-hidden="true" />
                        <Text size="sm" weight="semibold" color={on ? C.gr : C.sub}>
                          {on ? "On" : "Off"}
                          {isRequired ? (lang === "es" ? " · Obligatorio" : " · Required") : ""}
                        </Text>
                      </Row>
                    ) : (
                      <Toggle
                        on={on}
                        disabled={savingKey !== null}
                        onChange={() => flipNotification(n.key)}
                      />
                    )}
                  </Row>
                );
              })}
            </Stack>
          )}
          {notifyErr && (
            <Callout tone="danger" size="sm" style={{ marginTop: 8 }}>
              {notifyErr}
            </Callout>
          )}
        </Stack>

        {alertMsg.text && (
          <Callout
            tone={alertMsg.isError ? "danger" : "success"}
            size="base"
            weight="semibold"
            color={alertMsg.isError ? C.rd : C.gr}
            style={{ marginBottom: 16 }}
          >
            {alertMsg.text}
          </Callout>
        )}

        <Btn
          v="primary"
          onClick={saveNotificationPreferences}
          disabled={savingAlerts}
          style={{ width: "100%", justifyContent: "center" }}
        >
          {savingAlerts ? "Saving..." : "Save Phone Number"}
        </Btn>
      </Card>

      {/* CARD 3: Account Access Security Credentials */}
      <Card variant="raised" pad="lg">
        <Row
          as="h2"
          style={{
            margin: "0 0 6px",
            fontSize: "var(--text-xl)",
            fontWeight: "var(--weight-black)",
            color: C.navy,
          }}
        >
          <KeyRound size={18} aria-hidden="true" /> Access Credentials
        </Row>
        <Text as="p" size="base" color={C.sub} style={{ margin: "0 0 20px" }}>
          {t.profSecurity}
        </Text>

        <form onSubmit={handlePasswordChange}>
          <Fld label={t.profCurrentPw}>
            <Inp
              type="password"
              value={currentPass}
              onChange={(e) => setCurrentPass(e.target.value)}
              required
            />
          </Fld>
          <Divider dashed space={7} />
          <Fld label={t.profNewPw}>
            <Inp
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              required
            />
          </Fld>
          <Fld label={t.profConfirmPw}>
            <Inp
              type="password"
              value={confirmPass}
              onChange={(e) => setConfirmPass(e.target.value)}
              required
            />
          </Fld>
          {passMsg.text && (
            <Callout
              tone={passMsg.isError ? "danger" : "success"}
              size="base"
              weight="semibold"
              color={passMsg.isError ? C.rd : C.gr}
              style={{ marginBottom: 16 }}
            >
              {passMsg.text}
            </Callout>
          )}
          <Btn
            v="gold"
            type="submit"
            style={{ width: "100%", justifyContent: "center" }}
            disabled={submittingPass}
          >
            {submittingPass ? "Updating..." : "Update Password"}
          </Btn>
        </form>
      </Card>

      {/* CARD 4: Two-Factor Authentication. Directly under the password card on
          purpose — it is the same subject, and it is the half that still holds
          when the password is the part that leaks. */}
      <MfaPanel user={user} lang={lang} />

      {/* CARD 5: Account deletion. Last, because it is the least-used and the
          most consequential; Apple requires it be reachable in-app. */}
      <DeleteAccountPanel lang={lang} />
    </Stack>
  );
}
