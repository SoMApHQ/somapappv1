# Firebase exposure today (Part B)

Checked on 8 December 2026 against the live Realtime Database `somaptestt-default-rtdb`.

- **Reads:** I tested them with anonymous `?shallow=true` requests (keys only, no data downloaded).
- **Writes:** I did **not** test them, because a test write is a real write. The evidence comes from marker nodes that are already there, and from pages that write with no login.
- **Rules:** no rule was changed.

## 1. The short answer

**Anyone on the internet can read and write the whole database without logging in.**

- **Read.** `GET /.json?shallow=true` with no login returns all 94 top-level nodes (HTTP 200). Every node I tried returned 200, including the ones that have stricter rule files in the repo (`graduation`, `letters`, `lettersServer`). Those repo files are not what runs in production. `docs/SECURITY_AUDIT.md` (2 Sep 2026) records the live rules as `".read": true, ".write": true`.
- **Write.**
  - `security_test` holds `{"source":"security_audit","test_write":"vulnerability_test_20260902_233839"}`.
  - `z_test_write` holds `{"ok":true,"ts":1796619001752}` (written on 6 Dec 2026).
  - Both were written without a login.
  - `join.html` has also written to `joinApprovalsPending` from the public site without a login since 2025.

## 2. What sensitive data is exposed, node by node

| Node | What is in it | Read (anonymous) | Write (anonymous) |
|---|---|---|---|
| `students`, `schools/{id}/students` | Child's name, date of birth, **birth certificate number**, home address, **parents' names and phones**, religion and tribe, Cloudinary links to **passport photo, birth certificate, report card, medical documents**, every payment with payer phone | Open | Open |
| `admissionsPending` | Same as students, for children waiting for approval (with documents) | Open | Open |
| `joinApprovalsPending` | Child and parent details and documents from join.html (6 records; 5 still "pending" since January 2026) | Open | Open |
| `approvalsPending` / `approvalsHistory` | Child name, class, **parent phone**, amount, bank/M-Pesa reference, who recorded it | Open | Open |
| `parents` | Parent phones, referral codes | Open | Open |
| `users` | Staff emails, roles, school | Open | Open (anyone could give themselves `role: admin`) |
| `workers`, `years/{y}/workers` | Staff profiles, contracts, documents | Open | Open |
| `payroll_settings` | **Staff bank account names and numbers** | Open | Open |
| `shiftedStudents` | Children who left, parent phones, debts | Open | Open |
| `financeLedgers`, `finance`, `feesStructure`, `installmentPlans`, `studentOverrides`, `financeDedupe` | All fee and plan data | Open | Open |
| `bankAudit` | Bank-statement audit categories and aliases | Open | Open |
| `letters`, `lettersServer` | Letters (protected letters are encrypted in the browser, so their text stays safe) | Open | Open |
| `mengineyoVault` | Mengineyo operators and project codes | Open | Open |
| `transport*`, `bus_locations` | Children's stops and live bus positions | Open | Open |

**How the new Fomu ya Kujiunga avoids this:**
- Parents' form details, health answers, photos and certificates are kept in the Worker's private database (D1).
- The only thing written to Firebase before a child reports is a short summary: name, class, year, form number and NMB reference.
- The full record enters `students/` only at "Jiunge sasa", the same as every child today.

## 3. Which pages would break, and the rules I propose

The difficulty is that **60 pages that use the database do not load Firebase Auth at all**. Their requests carry no login, even when the user has logged in elsewhere, and workers use their own login rather than Firebase Auth.

| Group | Pages |
|---|---|
| School | admission.html, studentlist.html, admin-join-approvals.html, newapplications.html, schoolerp.html, attendance.html, classattendance.html, perstudentattendance.html, schoolcalendar.html |
| Finance | payment.html, receipt.html, reclassify_financepayments.html, financialstatements/fs_inputs.html, financialstatements/fs_preview.html |
| Workers | workersdashboard.html, workersmlinzi.html, secretary/secretaryhub.html, secretary/graduation_followup.html, and 10 worker task pages (lessonplan, lessonnotes, classjournal, schemes, logbooks, quality_assurance, departmental_hub, academic_materials, check_exams, exam_formats) |
| Preform One | prefoneclassjournal, prefonelessonplan, prefoneperstudentattendance, prefonereportform, prefoneshiftedkid, prefoneteachersnames |
| Other | 15 Mengineyo pages; 7 volunteer pages; societycashbook.html; multischool.html; hq-approvals.html; join.html (now retired) |

### Proposal 1: shut the anonymous **REST** door (small change, low risk)

```json
{ "rules": { ".read": "auth != null", ".write": "auth != null" } }
```

Before turning it on:
1. Enable **Anonymous sign-in** in Firebase Auth.
2. Add one line to the shared `firebase.js` and to the 60 pages above, so every page signs in anonymously before reading: `firebase.auth().signInAnonymously()` after loading `firebase-auth-compat.js`.

| | |
|---|---|
| **Breaks if turned on before step 2** | All 60 pages above (lists stay empty, saves fail), and the SMS Worker only if its service account were blocked (it is not: service accounts bypass rules). |
| **Gain** | Search engines, scrapers and anyone with `curl` can no longer read or write. |
| **Limit** | Someone who reads the page source can still sign in anonymously with the public API key. This proposal stops casual leaks, not a determined attacker. |

### Proposal 2: lock the most sensitive nodes to admins (medium change)

```json
{
  "rules": {
    ".read": "auth != null", ".write": "auth != null",
    "users":            { ".write": "auth != null && auth.token.firebase.sign_in_provider == 'google.com'" },
    "payroll_settings": { ".read":  "auth != null && auth.token.firebase.sign_in_provider == 'google.com'",
                          ".write": "auth != null && auth.token.firebase.sign_in_provider == 'google.com'" },
    "security_test": { ".read": false, ".write": false },
    "z_test_write":  { ".read": false, ".write": false }
  }
}
```

| | |
|---|---|
| **Breaks** | Any page that reads or writes `payroll_settings` without a Google login (payroll is opened by the accountant with Google login, so it keeps working). Workers' pages that update their own `users` record (none found). |
| **Note** | In Realtime Database rules, a parent `.read: true` cannot be narrowed by a child rule. That is why Proposal 1 (no open root) must come first. |

### Proposal 3: real protection (a project, not a rule)

**Goal:** per-school and per-role rules (`schools/$id/...` readable only by that school's staff, parents only their own children). This needs:
- every staff member, including workers, to have a real Firebase identity; or the Worker to mint Firebase custom tokens with `schoolId` and `role` claims after its own login check;
- rules that read those claims.

**Breaks:** every page whose access is not mapped. It needs a page-by-page rollout with a test account per role. I recommend planning this after the joining-form season.

## 4. What I recommend you decide

1. **Now:** delete the two test markers (`security_test`, `z_test_write`) and approve or reject the **5 old join.html requests** in `joinApprovalsPending` (15–26 January 2026). join.html is now retired, so no new ones can arrive from SoMAp.
2. **Next:** Proposal 1, in this order:
   1. Enable Anonymous Auth.
   2. I add anonymous sign-in to the 60 pages and test each.
   3. Only then do you switch the rule in the Firebase console.
3. **Later:** Proposal 2, then plan Proposal 3.

Nothing here has been deployed. Rule changes are yours to make in the Firebase console.
