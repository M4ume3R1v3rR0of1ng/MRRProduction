// e2e/global-setup.js
//
// Seeds one disposable company, its members, two stocked inventory items and one
// truck, using the service-role key exactly like scripts/verify-tenant-isolation.mjs
// does — a real company/user/session, not a mock. Runs once before the whole
// Playwright run; global-teardown.js removes everything it creates.
//
// State is handed to the spec files through a JSON file rather than an
// exported value, because Playwright's globalSetup and the test files run in
// separate processes with no shared memory.
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSupabaseEnv } from "./env.js";
import { totpCode, totpStep } from "./totp.js";

const STATE_FILE = path.join(fileURLToPath(new URL(".", import.meta.url)), ".e2e-state.json");
const TEST_SLUG = "zz-e2e-test";

const newPassword = () => `Test-${Math.random().toString(36).slice(2)}-9xQ!`;

// The auth users a cancelled run created and never deleted. Only accounts this
// file makes are touched: members of the test company whose address has the
// e2e-…@example.invalid shape seed() gives them. A real person who joined the
// test company is left alone. Read BEFORE the company goes, because its
// memberships go with it.
const TEST_EMAIL = /^e2e-[\w-]+@example\.invalid$/i;
async function leftoverTestUserIds(admin, companyId) {
  const { data: mems, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("company_id", companyId);
  if (error) throw error;
  const ids = (mems || []).map((m) => m.user_id);
  if (ids.length === 0) return [];
  const { data: profs, error: profErr } = await admin
    .from("profiles")
    .select("id, email")
    .in("id", ids);
  if (profErr) throw profErr;
  return (profs || []).filter((p) => TEST_EMAIL.test(String(p.email || ""))).map((p) => p.id);
}

export default async function globalSetup() {
  const { url, anonKey, serviceKey } = loadSupabaseEnv();
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  // Leftovers from a previous run that crashed, or was cancelled by a newer push
  // (cancel-in-progress in e2e.yml), before teardown ran.
  //
  // The delete's result used to be ignored. When it failed, the insert below hit
  // "duplicate key ... companies_slug_key" instead, which says nothing about why,
  // and every run from 2026-12-01 failed that way. Stop on the real reason.
  const { data: stale, error: staleErr } = await admin
    .from("companies")
    .select("id")
    .eq("slug", TEST_SLUG)
    .maybeSingle();
  if (staleErr) throw staleErr;
  if (stale) {
    const leftoverUsers = await leftoverTestUserIds(admin, stale.id);
    // A profile whose active company is this one blocks the delete
    // (profiles_active_company_id_fkey has no ON DELETE). Anyone still pointing
    // here is only asked to pick a company at their next sign-in.
    const { error: unpointErr } = await admin
      .from("profiles")
      .update({ active_company_id: null })
      .eq("active_company_id", stale.id);
    if (unpointErr) throw unpointErr;
    const { error: delErr } = await admin.from("companies").delete().eq("id", stale.id);
    if (delErr) {
      throw new Error(
        `Could not remove the leftover ${TEST_SLUG} company from an earlier run: ` +
          `${delErr.message}${delErr.details ? ` (${delErr.details})` : ""}`,
      );
    }
    // After the company, whose cascade removes what its users made inside it. A user
    // that still cannot go is only a stray account at a fake address; each run
    // makes new ones, so it never blocks the next run.
    for (const id of leftoverUsers) {
      const { error: userErr } = await admin.auth.admin.deleteUser(id);
      if (userErr)
        console.warn(`e2e setup: leftover test user ${id} not removed: ${userErr.message}`);
    }
  }

  const { data: company, error: companyErr } = await admin
    .from("companies")
    .insert({ name: "ZZ E2E Test Co", slug: TEST_SLUG, subscription_status: "active" })
    .select("id")
    .single();
  if (companyErr) throw companyErr;

  const runId = Date.now();
  const createdUserIds = [];
  try {
    await seed({ url, anonKey, admin, company, runId, createdUserIds });
  } catch (err) {
    // No state file yet, so global-teardown.js can't know what to remove — undo
    // it here instead of leaving auth users behind a half-seeded company.
    for (const id of createdUserIds) await admin.auth.admin.deleteUser(id).catch(() => {});
    await admin.from("companies").delete().eq("id", company.id);
    throw err;
  }
}

async function seed({ url, anonKey, admin, company, runId, createdUserIds }) {
  // An auth user plus the membership and profile rows a real invite would leave
  // behind. The password is returned so a spec can sign in as them.
  const createMember = async (key, fullName, role) => {
    const email = `e2e-${key}-${runId}@example.invalid`;
    const password = newPassword();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (error) throw error;
    const userId = data.user.id;
    createdUserIds.push(userId);
    await admin
      .from("memberships")
      .insert({ user_id: userId, company_id: company.id, role, active: true });
    await admin
      .from("profiles")
      .update({ full_name: fullName, active_company_id: company.id, active: true })
      .eq("id", userId);
    return { userId, email, password, name: fullName };
  };

  const adminUser = await createMember("admin", "ZZ E2E Admin", "admin");

  // A member with a role BuildJobsView's approve modal will actually offer as an
  // assignee (fieldUsers = role "field" or "Site Supervisor"). Never signed in —
  // just needs to exist so the "Assign to Site Supervisor" dropdown has
  // something to select.
  const supervisor = await createMember("supervisor", "ZZ E2E Supervisor", "field");

  // A driver: "employee" holds maint_submit but not maint_manage, so this is the
  // account that files a maintenance ticket without being able to act on it.
  const driver = await createMember("driver", "ZZ E2E Driver", "employee");

  // A non-admin who HAS been granted users_manage — the delegate 62 and 63 exist
  // for. "warehouse" holds none of it by default, so the grant below is the only
  // reason this account can manage users or read the log.
  //
  // has_perm() coalesces per key (override -> role_permissions -> default), so a
  // one-key jsonb grants exactly this and leaves the rest of the role alone.
  const delegate = await createMember("delegate", "ZZ E2E Delegate", "warehouse");
  await admin.from("role_permissions").upsert(
    {
      company_id: company.id,
      role: "warehouse",
      permissions: { users_manage: true, settings_manage: true },
    },
    { onConflict: "company_id,role" },
  );

  // One row for the delegate to find. Written with the service-role key because
  // logAction runs in a browser session, and the point here is that the row
  // exists before anyone signs in — so an empty log in the spec means RLS hid it,
  // not that nothing had happened yet.
  await admin.from("audit_logs").insert({
    company_id: company.id,
    user_id: adminUser.userId,
    user_email: adminUser.email,
    action_type: "E2E_SEED",
    description: "Seeded audit row for the delegated-read spec",
    metadata: { active_view: "system_core" },
    created_at: new Date().toISOString(),
  });

  // Whether supabase/63's policy is actually on this database. Probed with a real
  // session rather than by reading pg_policies, which the REST API does not
  // expose. Recorded rather than thrown, exactly like the MFA enrolment below: a
  // database missing 62/63 should fail the delegation spec by name, not every
  // other flow in the suite.
  let delegateAuditRows = null;
  let delegateSetupError = null;
  try {
    const asDelegate = createClient(url, anonKey, { auth: { persistSession: false } });
    const { error: signInErr } = await asDelegate.auth.signInWithPassword({
      email: delegate.email,
      password: delegate.password,
    });
    if (signInErr) throw signInErr;
    const { data: rows, error: readErr } = await asDelegate.from("audit_logs").select("id");
    if (readErr) throw readErr;
    delegateAuditRows = (rows || []).length;
    await asDelegate.auth.signOut();
  } catch (err) {
    delegateSetupError = err.message || String(err);
  }

  // An account with a verified TOTP factor. The admin API can list and delete
  // factors but not create one, so enrolment goes through the user's own session,
  // the same enroll -> challengeAndVerify sequence MfaPanel.jsx runs, answered
  // with a code computed from the returned secret.
  //
  // A failure here is recorded rather than thrown: it only makes the MFA spec
  // meaningless, and should fail that spec by name instead of every other flow.
  // (In practice: "MFA enroll is disabled for TOTP" when the project has TOTP
  // turned off under Authentication → Multi-Factor in the Supabase dashboard.)
  const mfaUser = await createMember("mfa", "ZZ E2E MFA User", "admin");
  let mfaSecret = null;
  let mfaEnrolledStep = null;
  let mfaSetupError = null;
  try {
    const asMfaUser = createClient(url, anonKey, { auth: { persistSession: false } });
    const { error: mfaSignInErr } = await asMfaUser.auth.signInWithPassword({
      email: mfaUser.email,
      password: mfaUser.password,
    });
    if (mfaSignInErr) throw mfaSignInErr;
    const { data: enrolled, error: enrollErr } = await asMfaUser.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "e2e authenticator",
    });
    if (enrollErr) throw enrollErr;
    mfaEnrolledStep = totpStep();
    const { error: verifyErr } = await asMfaUser.auth.mfa.challengeAndVerify({
      factorId: enrolled.id,
      code: totpCode(enrolled.totp.secret, mfaEnrolledStep),
    });
    if (verifyErr) throw verifyErr;
    mfaSecret = enrolled.totp.secret;
    await asMfaUser.auth.signOut();
  } catch (err) {
    mfaSetupError = err.message || String(err);
  }

  // Catalog items. Shape mirrors the real insert in
  // src/features/inventory/ItemFormModal.jsx — company_id is set explicitly
  // here because that field is normally filled by a DB trigger keyed off the
  // caller's session, which the service-role key has none of.
  const seedItem = async (key, name, unit, qty) => {
    const id = `i_e2e_${key}_${runId}`;
    const { error } = await admin.from("inventory").insert({
      id,
      company_id: company.id,
      name,
      cat: "Roofing Materials",
      unit,
      alrt: 5,
      batches: [
        {
          id: `b_e2e_${key}_${runId}`,
          rcvd: new Date().toISOString().slice(0, 10),
          qty,
          rem: qty,
          price: 25,
          by: adminUser.userId,
        },
      ],
    });
    if (error) throw error;
    return { id, name, unit, qty };
  };

  // Enough stock that the pipeline's 1-unit pull never trips the shortfall dialog.
  const pipelineItem = await seedItem("pipe", "ZZ E2E Test Shingle", "bundle", 100);
  // Its own item, so the receiving spec's arithmetic doesn't depend on whether
  // the pipeline spec has pulled from the other one yet.
  const receivingItem = await seedItem("rcv", "ZZ E2E Receiving Underlayment", "roll", 10);

  // One truck for the maintenance spec. Shape mirrors buildVehicle() in
  // src/features/fleet/AddVehicleModal.jsx.
  const vehicle = {
    id: `v_e2e_${runId}`,
    name: "ZZ-E2E-01",
    plate: "E2E-0001",
    type: "truck",
    yr: 2020,
    make: "Ford",
    model: "F-250",
    mi: 50000,
  };
  const { error: vehErr } = await admin.from("vehicles").insert({
    ...vehicle,
    company_id: company.id,
    lomi: vehicle.mi,
    oii: 5000,
    dii: 90,
    ldd: new Date().toISOString().slice(0, 10),
    mil: [],
    sl: [],
    assignedTo: "",
    status: "active",
  });
  if (vehErr) throw vehErr;

  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify(
      {
        companyId: company.id,
        // Every auth user created above, for global-teardown.js.
        userIds: createdUserIds,
        adminUserId: adminUser.userId,
        adminEmail: adminUser.email,
        adminPassword: adminUser.password,
        adminName: adminUser.name,
        supervisorUserId: supervisor.userId,
        supervisorName: supervisor.name,
        driverEmail: driver.email,
        driverPassword: driver.password,
        driverName: driver.name,
        delegateEmail: delegate.email,
        delegatePassword: delegate.password,
        delegateName: delegate.name,
        // 0 means RLS filtered the seeded row: supabase/63 is not on this database.
        delegateAuditRows,
        delegateSetupError,
        mfaEmail: mfaUser.email,
        mfaPassword: mfaUser.password,
        mfaSecret,
        mfaEnrolledStep,
        mfaSetupError,
        itemName: pipelineItem.name,
        receivingItem,
        vehicle,
      },
      null,
      2,
    ),
  );
}

export { STATE_FILE };
