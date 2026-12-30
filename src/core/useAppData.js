// src/core/useAppData.js
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { supabase } from "@/shared/utils/supabase";
import { storage } from "@/shared/utils/storage";
import { useNotify } from "@/shared/context/NotificationContext";
import { DEFAULT_ROLE_PERMS } from "@/shared/database/permissions";
import { tot } from "@/shared/utils/helpers";
import { defaultPrefs, mergePrefs, groupById } from "@/shared/utils/automations";
import { resolveMaintManagers, isUrgent } from "@/shared/utils/maintenanceNotifications";
import {
  resolveRolePreview,
  readPreviewRole,
  storePreviewRole,
  PREVIEW_ROLES,
} from "./rolePreview";

// Each member's admin-set notification switches (supabase/70), as { [userId]: prefs },
// attached to every user as `user.notify` so the browser notifiers can skip anyone
// switched off. Fails open: a missing table or a failed read means everyone gets the
// defaults, which is how things worked before the switches existed.
async function loadNotifyPrefs(companyId) {
  const { data, error } = await supabase
    .from("notification_prefs")
    .select("user_id, prefs")
    .eq("company_id", companyId);
  if (error) {
    console.warn("Notification switches unavailable, using defaults:", error.message);
    return {};
  }
  return Object.fromEntries((data || []).map((r) => [r.user_id, r.prefs || {}]));
}

export function useAppData() {
  const [loading, setLoading] = useState(true);
  // ── ADDED LACKING PROGRESS TRACKER STATE ──
  const [loadingProgress, setLoadingProgress] = useState(0);

  // The REAL signed-in identity. Everything inside this hook reads this one;
  // what leaves the hook as `curUser` is the role-preview view of it (see the
  // bottom of this file, and core/rolePreview.js).
  const [curUser, setCurUser] = useState(null);
  // Start empty, not seeded. Seeding the initial state meant Maumee River's trucks
  // and staff were the first thing rendered for EVERY company, for the moment before
  // the real fetch resolved. In a multi-tenant app that is another company's data on
  // screen, however briefly.
  const [users, setUsers] = useState([]);
  const [warehouses, setWH] = useState([]);
  const [inv, setInv] = useState([]);
  const [vehs, setVehs] = useState([]);
  const [reqs, setReqs] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [jobTrailers, setJobTrailers] = useState([]);
  const [rolePerms, setRolePerms] = useState({
    warehouse: { ...DEFAULT_ROLE_PERMS.warehouse },
    coordinator: { ...DEFAULT_ROLE_PERMS.coordinator },
    manager: { ...DEFAULT_ROLE_PERMS.manager },
    employee: { ...DEFAULT_ROLE_PERMS.employee },
    field: { ...DEFAULT_ROLE_PERMS.field },
    bookkeeper: { ...DEFAULT_ROLE_PERMS.bookkeeper },
  });

  const [userOverrides, setUserOverrides] = useState({});

  // ── "VIEW AS" ROLE PREVIEW ──
  //
  // The platform operator's recording tool: render the app as another role so a
  // training clip shows the screen that role really gets. See core/rolePreview.js
  // for why this is a rendering choice and not an access-control one.
  //
  // It lives here rather than in App.jsx because `userPerms` and the user object
  // every view gates on are both computed here. Resolved once, in one place, so a
  // view cannot end up with one role's nav and another's permissions.
  const [previewRole, setPreviewRoleState] = useState(readPreviewRole);

  const setPreviewRole = useCallback((role) => {
    const next = PREVIEW_ROLES.includes(role) ? role : null;
    storePreviewRole(next);
    setPreviewRoleState(next);
  }, []);

  const {
    viewUser,
    perms: userPerms,
    previewing,
  } = useMemo(
    () => resolveRolePreview({ user: curUser, previewRole, rolePerms, userOverrides }),
    [curUser, previewRole, rolePerms, userOverrides],
  );

  // Signing out drops the preview. sessionStorage already dies with the tab, but
  // signing out and back in as somebody else inside the same tab would otherwise
  // hand them a preview they never chose. Gated on !loading because curUser is
  // null for the whole first load, and clearing then would defeat the reload
  // persistence that makes this usable mid-recording.
  useEffect(() => {
    if (!loading && !curUser && previewRole) setPreviewRole(null);
  }, [loading, curUser, previewRole, setPreviewRole]);

  // ProfileView and UserManagementView hand back a user object they BUILT from
  // the one they were given — which, mid-preview, carries the preview role and a
  // flattened isPlatformAdmin. Writing that into state would make renaming
  // yourself on the profile screen quietly demote you for real, and the preview
  // would then be unexitable because the picker is gated on isPlatformAdmin.
  // Identity comes back off live state instead; only what a caller can
  // legitimately change gets through.
  const setCurUserGuarded = useCallback(
    (next) =>
      setCurUser((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (!previewRole || !resolved || !prev) return resolved;
        return { ...resolved, role: prev.role, isPlatformAdmin: prev.isPlatformAdmin };
      }),
    [previewRole],
  );

  // Table loads that errored during the last load() run. Non-empty triggers the
  // red "live data failed to load" banner in App — the affected lists are left
  // empty on purpose; plausible-looking seed data hid real outages.
  const [loadErrors, setLoadErrors] = useState([]);
  const [acculynxConfig, setAccuLynxConfig] = useState({
    apiKey: "",
    enabled: false,
    autoSync: true,
    proxyUrl: "",
    // No explicit folder chosen means the server files into "Job Paperwork", which
    // is where the office puts these by hand today, so this needs no setup beyond
    // the API token.
    documentFolderId: "",
    documentFolderName: "Job Paperwork",
  });
  const [logos, setLogos] = useState(null);
  // The company this session is working in: { id, name, slug, branding }.
  const [company, setCompany] = useState(null);
  // Per-company automation rules, one settings row per group (see utils/automations).
  // Off by default — automatic outbound email is opt-in per Settings → Automations.
  const [jobNotifications, setJobNotifications] = useState(() => defaultPrefs("jobs"));
  const [maintenanceNotifications, setMaintenanceNotifications] = useState(() =>
    defaultPrefs("maintenance"),
  );
  const [fleetNotifications, setFleetNotifications] = useState(() => defaultPrefs("fleet"));
  const [chatNotifications, setChatNotifications] = useState(() => defaultPrefs("chat"));
  // Read only by Settings: the servers that send inventory alerts read the row themselves.
  const [inventoryNotifications, setInventoryNotifications] = useState(() =>
    defaultPrefs("inventory"),
  );
  // Company-uploaded training clips and photos. The bundled product tour is NOT here:
  // it ships in the build via src/data/trainingVideos.js. See supabase/26.
  const [trainingMedia, setTrainingMedia] = useState([]);
  // Clips directed at specific people, with a due date and a watched stamp. See
  // supabase/48. Scoped by RLS, not here: a crew member reads their own rows, an
  // admin reads the whole company's.
  const [trainingAssignments, setTrainingAssignments] = useState([]);

  const { showToast } = useNotify();

  // Records which auth identity (user id, or null for anonymous) the last data load ran
  // under, so the auth listener below only refetches on a genuine identity change.
  const loadedAuthIdRef = useRef(null);

  // ── UNIFIED DATA INITIALIZATION ENGINE ──
  async function load() {
    console.log("Initializing Steadwerk boot sequence via useAppData...");
    try {
      setLoading(true);
      setLoadingProgress(10); // Start cache extraction step[cite: 6]

      const { data: { session } = {} } = await supabase.auth.getSession();
      loadedAuthIdRef.current = session?.user?.id || null;

      // A session that still owes its second factor is not signed in yet.
      // signInWithPassword hands back a live aal1 session even for an account with
      // a verified TOTP factor, and SIGNED_IN fires the moment the password is
      // accepted — so building curUser from it here put the dashboard on screen
      // before LoginScreen could show the code prompt, and a reload walked straight
      // past it from the stored session. Leave curUser unset (App sends a live
      // session without one to /login, where gateOnMfa asks for the code) and load
      // again on MFA_CHALLENGE_VERIFIED below.
      let owesSecondFactor = false;
      if (session?.user) {
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        owesSecondFactor = aal?.currentLevel === "aal1" && aal?.nextLevel === "aal2";
        if (owesSecondFactor) {
          loadedAuthIdRef.current = null;
          setCurUser(null);
        }
      }

      // ── Restore the signed-in user from the persisted session ──
      // Supabase keeps the session alive across reloads, but curUser was never
      // rehydrated from it — so a refresh dumped you back on the login screen even
      // though you were still authenticated. That also broke the company switcher,
      // which reloads the page on purpose.
      //
      // Identity now comes from the MEMBERSHIP (role is per-company), not from the
      // deprecated profiles.role.
      // The company this session operates in. Every read below is scoped to it
      // EXPLICITLY, not just through RLS: a platform admin's RLS can read EVERY
      // company, which pours all tenants' jobs, inventory, and users onto one
      // dashboard. Platform-wide oversight lives in the Owner Console instead.
      let activeCompanyId = null;
      if (session?.user && !owesSecondFactor) {
        const { data: prof } = await supabase
          .from("profiles")
          .select("full_name, active, active_company_id, is_platform_admin")
          .eq("id", session.user.id)
          .maybeSingle();

        let targetCompanyId = prof?.active ? prof.active_company_id : null;

        // No company selected yet. Signing in through the form always picks one,
        // through set_active_company() in LoginScreen — but a session restored
        // from storage never runs that code, because there was no form submit to
        // hang the selection off. With exactly one active membership there is
        // nothing to choose, so take it here rather than bouncing the user to a
        // picker with a single button on it. Two or more is left unset on
        // purpose: that choice is theirs, and LoginScreen has the picker for it.
        if (prof?.active && !targetCompanyId) {
          const { data: memberships } = await supabase
            .from("memberships")
            .select("company_id")
            .eq("user_id", session.user.id)
            .eq("active", true);
          if (memberships?.length === 1) {
            const { error: pickErr } = await supabase.rpc("set_active_company", {
              target: memberships[0].company_id,
            });
            if (!pickErr) targetCompanyId = memberships[0].company_id;
          }
        }

        if (targetCompanyId) {
          activeCompanyId = targetCompanyId;
          const { data: membership } = await supabase
            .from("memberships")
            .select("role, company_id, companies ( name )")
            .eq("user_id", session.user.id)
            .eq("company_id", targetCompanyId)
            .eq("active", true)
            .maybeSingle();

          if (membership) {
            setCurUser({
              id: session.user.id,
              email: session.user.email,
              name: prof.full_name,
              role: membership.role,
              active: true,
              companyId: membership.company_id,
              companyName: membership.companies?.name || null,
              isPlatformAdmin: prof.is_platform_admin === true,
            });
          } else if (prof.is_platform_admin === true) {
            // The platform owner visiting a tenant they hold no membership in.
            // There is no membership row to read a role or a company name off,
            // so take the name from companies directly — their RLS already
            // permits it. The server agrees they act as 'admin' here; see
            // active_role() in supabase/31.
            const { data: co } = await supabase
              .from("companies")
              .select("name")
              .eq("id", targetCompanyId)
              .maybeSingle();
            setCurUser({
              id: session.user.id,
              email: session.user.email,
              name: prof.full_name,
              role: "admin",
              active: true,
              companyId: targetCompanyId,
              companyName: co?.name || null,
              isPlatformAdmin: true,
              // Drives the persistent banner. Being inside someone else's data
              // must never be a state you can forget you are in.
              isVisiting: true,
            });
          }
        }
      }

      const [ax] = await Promise.all([storage.get("mrr-v7-acculynx").catch(() => null)]);

      if (ax?.value) setAccuLynxConfig((p) => ({ ...p, ...JSON.parse(ax.value) }));

      setLoadingProgress(25); // Cache verified, starting database lookups[cite: 6]

      // Smooth 9% progression helper for each completed query block[cite: 6]
      const trackProgress = (incrementValue) => {
        setLoadingProgress((prev) => Math.min(prev + incrementValue, 95));
      };

      // NO SEED FALLBACK ON EMPTY. This used to fall back to SEED_I / SEED_V /
      // SEED_JOBS / SEED_W / SEED_U whenever a table came back with zero rows.
      // That was defensible with one company; it is a serious bug with several.
      //
      // An empty table is the NORMAL state for a company that just signed up. With
      // the old behaviour, his brother's very first login would have shown him
      // Maumee River's trucks ('Truck 001'), warehouses, and staff ('Sam', 'Ian')
      // as though they were his own — real-looking data belonging to another
      // company, presented as his.
      //
      // Empty now renders empty. A FAILED query still records the failure so the UI
      // can say so, because fake data that looks real is worse than none.
      const failedTables = [];

      // The platform operator's own tenant (Steadwerk). It runs no roofing
      // operations, so every query below would return an empty set — eleven round
      // trips to prove there are no jobs at a company that will never have one.
      // The nav hides those views anyway (see Sidebar), so skip straight to the
      // company row, which is all the Owner Console shell needs.
      //
      // Read from `companies` rather than my_company() because that RPC is one of
      // the queries in the block being skipped, and this decision has to be made
      // before the block runs.
      let platformCompany = false;
      if (activeCompanyId) {
        const { data: coFlag } = await supabase
          .from("companies")
          .select("id, name, slug, branding, is_platform_company")
          .eq("id", activeCompanyId)
          .maybeSingle();
        platformCompany = coFlag?.is_platform_company === true;
        if (platformCompany) {
          setCompany(coFlag);
          if (coFlag.branding?.logo) setLogos(coFlag.branding.logo);
          setInv([]);
          setVehs([]);
          setJobs([]);
          setReqs([]);
          setJobTrailers([]);
          setWH([]);
          // The library is the one thing here that is NOT per-company (supabase/60),
          // and the Owner manages it from this tenant: Training is in this nav. It
          // used to be cleared with the rest, so the Owner saw an empty library
          // while every other company saw all of it.
          const { data: media, error: mediaErr } = await supabase
            .from("training_media")
            .select("*")
            .order("sort_order", { ascending: true })
            .order("created_at", { ascending: true });
          if (mediaErr) console.error("Training media failed to load:", mediaErr);
          setTrainingMedia(media || []);
          // Users and permissions DO matter here: Steadwerk has staff, and the
          // Users and Settings screens stay available to administer them.
          const { data: mems } = await supabase
            .from("memberships")
            .select("user_id, role, active")
            .eq("company_id", activeCompanyId);
          const memberIds = (mems || []).map((m) => m.user_id);
          const { data: profs } = memberIds.length
            ? await supabase.from("profiles").select("*").in("id", memberIds)
            : { data: [] };
          const roleByUser = Object.fromEntries((mems || []).map((m) => [m.user_id, m]));
          const notifyByUser = await loadNotifyPrefs(activeCompanyId);
          setUsers(
            (profs || []).map((p) => {
              const m = roleByUser[p.id];
              const withNotify = { ...p, notify: notifyByUser[p.id] || {} };
              return m ? { ...withNotify, role: m.role, active: m.active } : withNotify;
            }),
          );
          setLoadErrors([]);
          setLoadingProgress(100);
          return;
        }
      }

      // No active company: signed out, or signed in but not placed in one yet.
      //
      // Every query below filters on company_id, and PostgREST serialises a null
      // filter as the literal string "null" — which Postgres rejects the moment
      // it casts to uuid ("invalid input syntax for type uuid: \"null\"", 22P02).
      // So this block used to fire eleven malformed requests on every logged-out
      // boot and then report them as failed tables, which surfaces a data-loss
      // warning to someone whose session simply has nothing to load.
      //
      // Clearing rather than just returning matters on a user→user switch: the
      // previous account's inventory and jobs are still in state, and leaving
      // them there would show one company's data to the next person.
      if (!activeCompanyId) {
        setInv([]);
        setVehs([]);
        setJobs([]);
        setReqs([]);
        setJobTrailers([]);
        setWH([]);
        setUsers([]);
        setUserOverrides({});
        setTrainingMedia([]);
        setLoadErrors([]);
        setLoadingProgress(100);
        return;
      }

      await Promise.all([
        (async () => {
          const { data, error } = await supabase
            .from("inventory")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Inventory");
            setInv([]);
          } else setInv(data || []);
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("vehicles")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Fleet");
            setVehs([]);
          } else setVehs(data || []);
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("jobs")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Jobs");
            setJobs([]);
          } else setJobs(data || []);
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("maintenance_requests")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Maintenance Requests");
            setReqs([]);
          } else if (data && data.length > 0)
            setReqs(data.sort((a, b) => new Date(b.at) - new Date(a.at)));
          else setReqs([]);
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("job_trailers")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Trailer Assignments");
            setJobTrailers([]);
          } else setJobTrailers(data || []);
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("warehouses")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) {
            failedTables.push("Warehouses");
            setWH([]);
          } else setWH(data || []);
          trackProgress(9);
        })(),
        (async () => {
          // Scope to the ACTIVE company's members. RLS is NOT enough: a platform
          // admin can read every profile and membership, which would list every
          // company's people here. Filter memberships to this company, then pull only
          // those profiles.
          //
          // The role shown must be the MEMBERSHIP role, not profiles.role — the latter
          // is deprecated and, for someone who works at two companies, holds whichever
          // role was written last. Overlaying it here keeps the `users` shape the rest
          // of the app expects.
          const { data: mems } = await supabase
            .from("memberships")
            .select("user_id, role, active")
            .eq("company_id", activeCompanyId);
          const memberIds = (mems || []).map((m) => m.user_id);
          const { data, error } = memberIds.length
            ? await supabase.from("profiles").select("*").in("id", memberIds)
            : { data: [], error: null };

          if (error) {
            failedTables.push("Users");
            setUsers([]);
          } else {
            const roleByUser = Object.fromEntries((mems || []).map((m) => [m.user_id, m]));
            const notifyByUser = await loadNotifyPrefs(activeCompanyId);
            setUsers(
              (data || []).map((p) => {
                const m = roleByUser[p.id];
                const withNotify = { ...p, notify: notifyByUser[p.id] || {} };
                return m ? { ...withNotify, role: m.role, active: m.active } : withNotify;
              }),
            );
          }
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("role_permissions")
            .select("*")
            .eq("company_id", activeCompanyId);
          // On failure the safe DEFAULT_ROLE_PERMS stay in effect, but the
          // user is told — admin-customized permissions silently reverting
          // to defaults is otherwise invisible.
          if (error) failedTables.push("Permissions");
          else if (data && data.length > 0) {
            const formattedRolePerms = {};
            data.forEach((row) => {
              // Layer stored perms over defaults so perm keys added after the
              // row was saved (e.g. fleet_photo_delete) resolve to their default
              // instead of undefined/false until an admin toggles them.
              formattedRolePerms[row.role] = {
                ...(DEFAULT_ROLE_PERMS[row.role] || {}),
                ...row.permissions,
              };
            });
            setRolePerms((p) => ({ ...p, ...formattedRolePerms }));
          }
          trackProgress(9);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("user_permission_overrides")
            .select("*")
            .eq("company_id", activeCompanyId);
          if (error) failedTables.push("User Permission Overrides");
          else if (data && data.length > 0) {
            const formattedUserOv = {};
            data.forEach((row) => {
              formattedUserOv[row.user_id] = row.overrides;
            });
            setUserOverrides(formattedUserOv);
          }
          trackProgress(7);
        })(),
        (async () => {
          // Branding (logo, colors, name) lives on the company row now. A user can
          // belong to several companies, so this goes through my_company() — which
          // returns exactly the ACTIVE one — rather than selecting from `companies`
          // and hoping there's only one row.
          const { data, error } = await supabase.rpc("my_company");
          const row = Array.isArray(data) ? data[0] : data;
          if (!error && row) {
            setCompany(row);
            if (row.branding?.logo) setLogos(row.branding.logo);
          }
          trackProgress(7);
        })(),
        (async () => {
          const { data, error } = await supabase
            .from("settings")
            .select("value")
            .eq("key", "acculynx_config")
            .eq("company_id", activeCompanyId)
            .maybeSingle();
          if (!error && data?.value) {
            try {
              setAccuLynxConfig((p) => ({ ...p, ...JSON.parse(data.value) }));
            } catch (e) {
              console.error("Failed to parse stored AccuLynx config:", e);
            }
          }
          // The API key itself is not readable by the browser (column privileges),
          // so ask whether one is configured rather than trying to read it back.
          const { data: status } = await supabase.rpc("company_integration_status");
          if (status?.acculynxConfigured) {
            setAccuLynxConfig((p) => ({ ...p, apiKeyConfigured: true }));
          }
          trackProgress(7);
        })(),
        (async () => {
          // Ordered here rather than in the view so the list is already right if
          // anything else ever renders it. A missing table (migration 26 not run)
          // leaves the library empty rather than failing the whole boot.
          //
          // No tier filter, because there are no longer tiers: one library,
          // Steadwerk's, read by every company (supabase/60). The filter that used
          // to be here asked for "global clips plus this company's private ones",
          // which was the right query for supabase/45 and is now just a way to
          // hide rows from a tenant that is entitled to all of them.
          const { data, error } = await supabase
            .from("training_media")
            .select("*")
            .order("sort_order", { ascending: true })
            .order("created_at", { ascending: true });
          if (error) {
            console.error("Training media failed to load:", error);
            return;
          }
          setTrainingMedia(data || []);
        })(),
        // Training assignments (supabase/48). RLS decides the scope for us: a
        // crew member's request comes back as their own rows only, an admin's as
        // the whole company's, so there is one query here rather than a branch
        // on role. A missing table (48 not run) leaves this empty and the
        // feature simply absent, the same way the library handles 26.
        (async () => {
          const { data, error } = await supabase
            .from("training_assignments")
            .select("*")
            .order("due_on", { ascending: true, nullsFirst: false })
            .order("assigned_at", { ascending: true });
          if (error) {
            console.error("Training assignments failed to load:", error);
            return;
          }
          setTrainingAssignments(data || []);
        })(),
        // One settings row per automation group. Read them in parallel and merge each
        // onto its registry defaults, so a key added to the registry after a company
        // last saved resolves to that key's default instead of undefined.
        ...[
          ["jobs", setJobNotifications],
          ["maintenance", setMaintenanceNotifications],
          ["fleet", setFleetNotifications],
          ["chat", setChatNotifications],
          ["inventory", setInventoryNotifications],
        ].map(([groupId, setPrefs]) =>
          (async () => {
            const settingsKey = groupById(groupId)?.settingsKey;
            if (!settingsKey) return;
            // Scoped to the active company explicitly, like acculynx_config above. A
            // platform admin's RLS reads EVERY company's row for this key, so once a
            // second company had saved its rules maybeSingle() errored, the error was
            // swallowed, and the switches came back off after every save.
            if (!activeCompanyId) return;
            const { data, error } = await supabase
              .from("settings")
              .select("value")
              .eq("key", settingsKey)
              .eq("company_id", activeCompanyId)
              .maybeSingle();
            if (error) {
              console.error(`Failed to load ${groupId} automation prefs:`, error);
              return;
            }
            if (data?.value) {
              try {
                setPrefs(mergePrefs(groupId, JSON.parse(data.value)));
              } catch (e) {
                console.error(`Failed to parse stored ${groupId} automation prefs:`, e);
              }
            }
          })(),
        ),
      ]);

      setLoadErrors(failedTables);
      setLoadingProgress(100);
      console.log("Core synchronization complete. Hook environment primed.");
    } catch (e) {
      console.error("Critical failure during app instantiation sequence:", e);
      setLoadErrors(["App Startup"]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  // ── POST-LOGIN DATA REFETCH ──
  // The boot load above can run before anyone is signed in; RLS then returns zero rows
  // and every table falls back to seed data. Re-run the full load whenever a different
  // identity signs in. The id guard skips the SIGNED_IN echoes supabase emits on tab
  // refocus, so this only fires on real anonymous→user or user→user transitions.
  useEffect(() => {
    const { data: { subscription } = {} } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        loadedAuthIdRef.current = null;
        return;
      }
      if (event === "SIGNED_IN" && session?.user && session.user.id !== loadedAuthIdRef.current) {
        loadedAuthIdRef.current = session.user.id;
        load();
      }
      // The second factor was just verified at login: the aal1 load held this user
      // back (leaving the ref null), so this is the load that signs them in. The id
      // guard skips enrolment in MfaPanel, which verifies from a session that is
      // already fully loaded.
      if (
        event === "MFA_CHALLENGE_VERIFIED" &&
        session?.user &&
        session.user.id !== loadedAuthIdRef.current
      ) {
        loadedAuthIdRef.current = session.user.id;
        load();
      }
    });
    return () => subscription?.unsubscribe();
  }, []);

  // ── BACKGROUND STORAGE SYNCHRONIZER EFFECTS ──
  useEffect(() => {
    if (!loading) storage.set("mrr-v7-roleperms", JSON.stringify(rolePerms)).catch(() => {});
  }, [rolePerms, loading]);
  useEffect(() => {
    if (!loading) storage.set("mrr-v7-userov", JSON.stringify(userOverrides)).catch(() => {});
  }, [userOverrides, loading]);
  useEffect(() => {
    if (!loading) storage.set("mrr-v7-acculynx", JSON.stringify(acculynxConfig)).catch(() => {});
  }, [acculynxConfig, loading]);

  // ── TEAM CHAT UNREAD TRACKING ──
  const [chatUnread, setChatUnread] = useState(0);

  const markChatRead = async () => {
    if (!curUser) return;
    setChatUnread(0);
    try {
      // company_id is omitted on purpose — the column DEFAULTs to active_company_id(),
      // so Postgres fills it before resolving the conflict. The PK is (company_id,
      // user_id) now, and the conflict target has to match it exactly.
      await supabase
        .from("team_chat_reads")
        .upsert(
          { user_id: curUser.id, last_read_at: new Date().toISOString() },
          { onConflict: "company_id,user_id" },
        );
    } catch (err) {
      console.error("Failed to update chat read state:", err);
    }
  };

  // ── TRAINING TAB UNREAD TRACKING ──
  // Same shape as chat above, against training_media_reads (supabase/46) instead
  // of team_chat_reads. No realtime subscription: trainingMedia itself only loads
  // at boot/login (see the load() effect), so this recomputes whenever that array
  // changes rather than listening for inserts on its own.
  const [trainingUnread, setTrainingUnread] = useState(0);

  const markTrainingRead = async () => {
    if (!curUser) return;
    setTrainingUnread(0);
    try {
      await supabase
        .from("training_media_reads")
        .upsert(
          { user_id: curUser.id, last_read_at: new Date().toISOString() },
          { onConflict: "company_id,user_id" },
        );
    } catch (err) {
      console.error("Failed to update training read state:", err);
    }
  };

  useEffect(() => {
    if (!curUser) return;
    let cancelled = false;

    (async () => {
      try {
        const { data: readRow } = await supabase
          .from("training_media_reads")
          .select("last_read_at")
          .eq("user_id", curUser.id)
          .eq("company_id", curUser.companyId)
          .maybeSingle();

        if (!readRow?.last_read_at) {
          // First time ever seeing Training — mark caught up instead of flagging
          // the whole pre-existing library as unread.
          await supabase
            .from("training_media_reads")
            .upsert(
              { user_id: curUser.id, last_read_at: new Date().toISOString() },
              { onConflict: "company_id,user_id" },
            );
          if (!cancelled) setTrainingUnread(0);
          return;
        }

        const unread = trainingMedia.filter(
          (m) =>
            m.created_by !== curUser.id && new Date(m.created_at) > new Date(readRow.last_read_at),
        ).length;
        if (!cancelled) setTrainingUnread(unread);
      } catch (err) {
        console.error("Failed to compute training unread count:", err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [curUser, trainingMedia]);

  // What the sidebar actually shows on Training: clips added since you last
  // looked, PLUS clips somebody is waiting on you to watch.
  //
  // The two halves clear differently, on purpose. The unread half is "new since
  // you looked" and zeroes the moment you open Training. The assignment half is
  // work you owe and only clears when you mark it watched — opening the tab and
  // leaving does not settle it. That is the difference between a notification
  // and a to-do, and a badge that cleared on sight would make an assignment the
  // weaker of the two signals rather than the stronger one.
  const trainingOutstanding = useMemo(
    () =>
      curUser
        ? trainingAssignments.filter((a) => a.user_id === curUser.id && !a.completed_at).length
        : 0,
    [curUser, trainingAssignments],
  );
  const trainingBadge = trainingUnread + trainingOutstanding;

  useEffect(() => {
    if (!curUser) return;
    let cancelled = false;

    (async () => {
      try {
        const { data: readRow } = await supabase
          .from("team_chat_reads")
          .select("last_read_at")
          .eq("user_id", curUser.id)
          .eq("company_id", curUser.companyId)
          .maybeSingle();

        if (!readRow?.last_read_at) {
          // First time ever seeing chat — mark caught up instead of dumping the whole backlog as "unread".
          // team_chat_reads PK is (company_id, user_id); company_id comes from the column DEFAULT.
          await supabase
            .from("team_chat_reads")
            .upsert(
              { user_id: curUser.id, last_read_at: new Date().toISOString() },
              { onConflict: "company_id,user_id" },
            );
          if (!cancelled) setChatUnread(0);
          return;
        }

        const { count } = await supabase
          .from("team_chat_messages")
          .select("id", { count: "exact", head: true })
          .eq("company_id", curUser.companyId)
          .gt("created_at", readRow.last_read_at)
          .neq("user_id", curUser.id);

        if (!cancelled) setChatUnread(count || 0);
      } catch (err) {
        console.error("Failed to compute chat unread count:", err);
      }
    })();

    const channel = supabase
      .channel("realtime-chat-unread")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "team_chat_messages" },
        (payload) => {
          if (payload.new.user_id !== curUser.id) {
            setChatUnread((prev) => prev + 1);
          }
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [curUser]);

  // ── LIVE PERMISSION REFRESH ──
  // Permissions used to load once at login and go stale until re-login — an admin
  // toggling a role's access wouldn't reach anyone already signed in (the source of
  // the "I turned it on but it won't let him" confusion). Subscribe to changes on the
  // permission tables and re-pull; userPerms recomputes automatically from the new
  // rolePerms/userOverrides. RLS scopes the events to the caller's own company.
  useEffect(() => {
    if (!curUser) return;

    const refetchPerms = async () => {
      const [{ data: rp }, { data: ov }] = await Promise.all([
        supabase.from("role_permissions").select("*").eq("company_id", curUser.companyId),
        supabase.from("user_permission_overrides").select("*").eq("company_id", curUser.companyId),
      ]);
      if (rp) {
        const formatted = {};
        rp.forEach((row) => {
          formatted[row.role] = { ...(DEFAULT_ROLE_PERMS[row.role] || {}), ...row.permissions };
        });
        setRolePerms((p) => ({ ...p, ...formatted }));
      }
      const formattedOv = {};
      (ov || []).forEach((row) => {
        formattedOv[row.user_id] = row.overrides;
      });
      setUserOverrides(formattedOv);
    };

    const channel = supabase
      .channel("realtime-perms")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "role_permissions" },
        refetchPerms,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "user_permission_overrides" },
        refetchPerms,
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [curUser]);

  // ── REALTIME: MAINTENANCE REQUEST LIFECYCLE ──
  // Two directions on one channel, both fixing the same underlying gap: `reqs` only
  // ever loaded once (sign-in, or a manual reload), so both of the Dashboard's own
  // maintenance banners — the "new request" one (maintAlert, for maint_manage
  // holders) and the "your vehicle is ready" one (statusAlert, for the driver who
  // filed it) — depend on state that could be stale for anyone already signed in
  // when the row changed. RLS scopes both events to the caller's own company, so no
  // explicit filter is needed.
  //
  //   INSERT → tell whoever can act on it (same as before).
  //   UPDATE → tell the driver who filed it, once it's scheduled or completed.
  useEffect(() => {
    if (!curUser) return;

    const channel = supabase
      .channel("realtime-maint-requests")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "maintenance_requests" },
        (payload) => {
          const row = payload.new;
          // The filer's own client already appended the row optimistically
          // (handleCreateRequest / FleetManagementView's file flow) before the insert
          // even resolves — skip the dupe rather than showing it twice.
          setReqs((prev) => (prev.some((r) => r.id === row.id) ? prev : [row, ...prev]));

          // Nobody gets alerted to their own filing, matching the email automation's
          // excludeUserId rule and the dashboard popup's acked_by rule.
          if (String(row.uid) === String(curUser.id)) return;
          if (row.status !== "pending") return;

          // userPerms, not a fresh getEffectivePerms off the real user: a role
          // preview has to silence the toasts that role never sees, or a clip
          // recorded as an employee still gets the manager's "new request"
          // popup across it mid-sentence.
          if (!userPerms.maint_manage) return;

          const urgent = isUrgent(row);
          showToast(
            `New maintenance request: ${row.vname || "a vehicle"}${
              urgent ? " — URGENT" : ""
            }, filed by ${row.uname || "a teammate"}.`,
            urgent ? "warning" : "success",
            urgent ? 10000 : 6000,
          );
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "maintenance_requests" },
        (payload) => {
          const row = payload.new;
          setReqs((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...row } : r)));

          // newforrequester is the same flag MaintenanceRequestsView's updateStatus
          // (the "scheduled" path) and supabase/38_complete_service_notifies_driver.sql
          // (the "completed" path) both set — and both already skip setting it when the
          // actor updating the ticket is the driver themself, so this only needs to
          // check who the row belongs to.
          if (!(row.newforrequester || row.newForRequester)) return;
          if (String(row.uid) !== String(curUser.id)) return;

          if (row.status === "completed") {
            showToast(
              `Your vehicle, ${row.vname || "your vehicle"}, is ready — maintenance complete.`,
              "success",
              8000,
            );
          } else if (row.status === "scheduled") {
            showToast(
              `Your maintenance request for ${row.vname || "your vehicle"} has been scheduled.`,
              "success",
              8000,
            );
          }
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // userPerms replaces rolePerms/userOverrides here: it is derived from both,
    // plus the active role preview, so the handler above re-reads the right
    // permissions when any of the three change.
  }, [curUser, userPerms]);

  // ── REALTIME: OIL-DUE NOTICES (in-app fallback while iOS push is pending) ──
  // send-maintenance-push-notices.js writes one oil_due_notices row per vehicle
  // per escalation cycle, driver_id set to the assigned driver. supabase/40
  // gives that driver (and only that driver) SELECT on their own rows, and
  // Realtime fans postgres_changes out through each subscriber's own RLS — so
  // like the maintenance_requests channel above, no client-side uid filter is
  // needed; this driver is the only one who will ever receive this row's events.
  //
  // The job only ever WRITES a row on a real action (see decideNoticeAction in
  // that file), so which timestamp was JUST set says which notice this is
  // without needing the pre-image.
  //
  // "Just set" and not merely "present": every write carries the other stamps
  // forward, so by the second week of a cycle a row can have all of them. A
  // row that is merely PRESENT says what has ever happened; the one written
  // moments ago says what is happening now. Realtime only streams actual
  // changes, so the row arriving here was written seconds before it — which
  // makes recency a reliable discriminator, and FRESH_MS generous enough to
  // absorb clock skew between Postgres and the browser while staying far
  // inside the one-write-per-vehicle-per-day cadence.
  //
  // This replaces an earlier test of "resolved_at is absent", which broke on
  // the escalation ladder supabase/53 introduced: once a request had paused a
  // cycle, paused_at stayed set, so the driver got no toast when the request
  // was closed without an oil change and the urgent escalation resumed — the
  // one moment they most needed it. A stall notice writes only
  // stall_last_sent_at and so still raises nothing here, which is correct:
  // stalls are the manager's business, not the driver's.
  //
  // Voiced as the assistant rather than a bare system banner, and delivered
  // twice: this toast (guaranteed visible even if the driver never opens the
  // chat) plus — separately, in send-maintenance-push-notices.js itself — a
  // chat_messages row (supabase/41) that ChatWidget picks up over its OWN
  // realtime subscription. That used to be a window event this hook
  // dispatched for ChatWidget to catch, back when the reminder only ever
  // lived in local component state; now the backend job writes the durable
  // copy directly, so this effect only needs to handle the toast.
  useEffect(() => {
    if (!curUser) return;

    const FRESH_MS = 6 * 60 * 60 * 1000;
    const justSet = (ts) => {
      if (!ts) return false;
      const at = new Date(ts).getTime();
      return Number.isFinite(at) && Math.abs(Date.now() - at) < FRESH_MS;
    };

    const notifyFromRow = (row) => {
      const vehicleName = row.vehicle_name || "a vehicle";
      const isUrgent = justSet(row.urgent_last_sent_at);
      let text = null;
      if (isUrgent) {
        text = `URGENT — ${vehicleName}'s oil change is overdue and no maintenance request has been filed yet. Want me to help you file one?`;
      } else if (justSet(row.heads_up_sent_at)) {
        text = `Heads up — ${vehicleName}'s oil change is projected due around ${row.projected_due_date}. Let me know if you'd like help requesting maintenance for it.`;
      }
      if (!text) return;

      showToast(`A.N.V.I.L.: ${text}`, isUrgent ? "warning" : "success", isUrgent ? 12000 : 8000);
    };

    const channel = supabase
      .channel("realtime-oil-due-notices")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "oil_due_notices" },
        (payload) => notifyFromRow(payload.new),
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "oil_due_notices" },
        (payload) => notifyFromRow(payload.new),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [curUser]);

  // ── TRAINING ASSIGNMENTS, LIVE (supabase/49 put the table on the realtime
  // publication; 48's policy already limits the stream to your own rows) ──
  //
  // Two jobs in one subscription. It folds the row into local state, so an admin
  // assigning something while you are looking at Training makes it appear
  // without a reload — and it toasts when one of the nightly sweep's sent-stamps
  // lands, which is the in-app leg of send-training-due-notices.js's four
  // channels.
  //
  // The toast fires on the STAMP, not on the due date: the sweep is the one
  // thing that knows it has decided to notify you today, and reading the
  // deadline here instead would re-toast on every unrelated update to the row.
  //
  // "Did the stamp just land" is answered against `since` — the moment this
  // subscription opened — rather than by diffing payload.old. Realtime only
  // carries the primary key in `old` unless the table is REPLICA IDENTITY FULL,
  // so a diff would see every stamp as new and fire again the next time anyone
  // touched the row (an admin re-dating it, say). A stamp older than `since` is
  // a notice from a sweep that ran before this tab was open: the email and the
  // chat message already carried it, and the assignment is sitting in the list.
  useEffect(() => {
    if (!curUser) return;
    const since = new Date().toISOString();

    const fold = (row) =>
      setTrainingAssignments((prev) => {
        const i = prev.findIndex((a) => a.id === row.id);
        if (i === -1) return [...prev, row];
        const next = [...prev];
        next[i] = row;
        return next;
      });

    const channel = supabase
      .channel("realtime-training-assignments")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "training_assignments" },
        (payload) => fold(payload.new),
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "training_assignments" },
        (payload) => {
          const row = payload.new;
          fold(row);
          if (row.completed_at) return;

          // Voiced as the assistant, matching the durable chat message the sweep
          // writes for the same event, so the toast and the message in the chat
          // read as one thing rather than two systems talking at once.
          if (row.overdue_last_sent_at && row.overdue_last_sent_at > since) {
            showToast(
              "A.N.V.I.L.: You have assigned training that is now overdue. Open Training to watch it and mark it done.",
              "warning",
              12000,
            );
          } else if (row.heads_up_sent_at && row.heads_up_sent_at > since) {
            showToast(
              "A.N.V.I.L.: You have training due soon. Open Training to watch it and mark it done.",
              "info",
              8000,
            );
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "training_assignments" },
        (payload) => setTrainingAssignments((prev) => prev.filter((a) => a.id !== payload.old?.id)),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // showToast is stable from the notification context; listing it here would
    // tear the subscription down and rebuild it on every provider render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curUser]);

  // ── COMPUTED MEMO VALUES ──
  const pendingReqCount = useMemo(() => reqs.filter((r) => r.status === "pending").length, [reqs]);
  const lowStockCount = useMemo(() => inv.filter((i) => tot(i) <= i.alrt).length, [inv]);
  const newJobsForMe = useMemo(
    () =>
      curUser
        ? jobs.filter((j) => j.newforassigned && (j.assignedto || j.assignedTo) === curUser.id)
            .length
        : 0,
    [jobs, curUser],
  );
  const jobsAwaitingCloseCount = useMemo(
    () => jobs.filter((j) => j.status === "completed").length,
    [jobs],
  );
  const activeLogo = logos || null;

  // Who a new maintenance request emails: the maint_manage holders, resolved once here
  // rather than threading rolePerms and userOverrides into every view that can file one.
  // Same predicate as the dashboard popup, so the email and the popup always agree.
  const maintManagers = useMemo(
    () => resolveMaintManagers(users, rolePerms, userOverrides),
    [users, rolePerms, userOverrides],
  );

  // ── SIGN-IN ALERT: tell whoever can close jobs how many are waiting ──
  useEffect(() => {
    if (!curUser) return;
    if (!userPerms.jobs_close) return;
    const count = jobs.filter((j) => j.status === "completed").length;
    if (count > 0) {
      showToast(
        `${count} completed job${count !== 1 ? "s" : ""} waiting to be closed out once AccuLynx pricing is confirmed.`,
        "warning",
        8000,
      );
    }
    // Fires once per sign-in (curUser.id change), not on every jobs/rolePerms update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curUser?.id]);

  return {
    loading,
    loadingProgress, // Safely exposed to App.jsx for visual tracking
    loadErrors,
    reload: load,
    // The user the app RENDERS from. Identical to the real one unless a role
    // preview is running, in which case `role` and `isPlatformAdmin` are the
    // preview's; id, email, name and companyId are always the real ones, so
    // every write stays attributable. core/rolePreview.js has the full rules.
    curUser: viewUser,
    // The real identity, for the two things that must not follow the preview:
    // the picker's own entitlement check, and the banner that offers the way out.
    realUser: curUser,
    setCurUser: setCurUserGuarded,
    // null when not previewing; the role being previewed otherwise.
    previewRole: previewing,
    setPreviewRole,
    users,
    setUsers,
    warehouses,
    setWH,
    inv,
    setInv,
    vehs,
    setVehs,
    reqs,
    setReqs,
    jobs,
    setJobs,
    jobTrailers,
    setJobTrailers,
    rolePerms,
    setRolePerms,
    userOverrides,
    setUserOverrides,
    acculynxConfig,
    setAccuLynxConfig,
    chatUnread,
    markChatRead,
    trainingUnread,
    trainingBadge,
    trainingOutstanding,
    markTrainingRead,
    logos,
    setLogos,
    company,
    setCompany,
    jobNotifications,
    setJobNotifications,
    maintenanceNotifications,
    setMaintenanceNotifications,
    fleetNotifications,
    setFleetNotifications,
    chatNotifications,
    setChatNotifications,
    inventoryNotifications,
    setInventoryNotifications,
    maintManagers,
    trainingMedia,
    trainingAssignments,
    setTrainingAssignments,
    setTrainingMedia,
    pendingReqCount,
    lowStockCount,
    newJobsForMe,
    jobsAwaitingCloseCount,
    activeLogo,
    userPerms,
  };
}
