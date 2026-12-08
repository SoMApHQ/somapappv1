# Fomu ya Kujiunga online: investigation memo (Step 1, no code)

Date: 8 December 2026. Branch: `main` at `ae537e0`. Nothing was changed, written, sent or deployed. This file is the only file created.

**Sources.** The PDF `Fomu_ya_Kujiunga_Socrates_2027.pdf` was neither attached nor in the repo (`docs/fomu/` did not exist). I worked from the full text in the prompt and its appendix corrections. I read the repo only. I did not read live Firebase, so section 7 lists the live checks to make before building.

---

## 1. What exists today

### 1.1 There are four joining systems, and only one is in real use

| # | Files | What it does | In use? |
|---|---|---|---|
| A | `ToSchoolerp/admission.html` (Student Registration modal) | Office types the child, fee/year, payment plan and a **Joining Form Payment** block. It writes `admissionsPending/{year}/{draftId}` and an `approvalsPending` record with `sourceModule: 'admission'`. On approval, `commitAdmissionApproval()` (`Todashboardhtml/approvals.js` ~L1977) creates `students/{key}`, `years/{y}/students`, `enrollments/{y}`, `years/{y}/enrollments` and `admittedStudents`. | **Yes. This is the real path.** |
| B | `join.html` (public), `admin-joinapprovals.html`, `ToSchoolerp/admin-join-approvals.html` + `joinApprovalPage.js` + `joinApprovalRenderer.js` | Anonymous public form. It writes to root `joinApprovalsPending` straight from the browser, uploads to Cloudinary, and builds a PDF with pdf-lib. The admin page approves **straight into `students/`**, with no year index, no enrollment, no joining fee and no approvals.html step. | Linked from `index.html` and `login.html` ("Admissions") and from the `parent.html` referral link. Looks legacy. |
| C | `ToSchoolerp/newapplications.html` + `.js` + `js/joining-helpers.js` (`window.JoiningService`) | "Joining applications": `schools/{id}/joiningApplications/{year}`, M-Pesa Lipa Namba 13768688, queues `approvalsPending` with `sourceModule: 'joining'`. On approval, `commitJoiningPayment()` only flips `paymentVerificationStatus` to `verified` and `status` to `paid_form_issued`. There is a "push to admission" queue at `joiningAdmissionsQueue/{year}`. | **Orphan.** No page links to newapplications.html. |
| D | `ToSchoolerp/pushtoadmission.js` | Card "Ready from joining forms" that pre-fills the registration form from `joiningAdmissionsQueue`. | **Dead code.** No HTML loads it, and nothing reads `window.currentJoiningAppToAdmit`. |

### 1.2 Where the "Joining fee: TSh 7,000 • Ref: CASH • Received by: MNYORE" line comes from

- It is `students/{key}.joiningFormPayment` (`amount`, `reference`, `receivedBy`, `method`, `paidAt`, `approvalId`, `approvedAt`), which `commitAdmissionApproval()` writes from the draft's `payment` block.
- `admission.html` renders it at about L2625–2655. It pre-fills `7000` (`syncFormSchoolFields`, about L618). The reference placeholder is "MPESA-1234". The method list is cash / mpesa / bank / other, with no NMB.
- **Edit Joining Form** (about L2756–2850) writes `joiningFormPayment` **directly** to `students/{key}`, with a `corrections[]` audit trail and no approval. **Confirm** and **Approve (office)** do the same (`confirmedBy`, `approvedInOffice`).
- Finance never counts joining fees. `finance.html` reads `approvalsHistory` only for modules containing "finance", and `shared/finance_math.js` never reads `joiningFormPayment`. A joining fee therefore cannot leak into school-fee ledgers.

### 1.3 Firebase nodes involved

| Node | Written by | Notes |
|---|---|---|
| `admissionsPending/{year}/{draftId}` | admission.html (via `P()`, so root for Socrates and scoped for others) | Draft with `studentData`, `documents`, `payment`, `reservedStudentKey`, `schoolId`. |
| `approvalsPending/{id}` / `approvalsHistory/{year}/{month}/{id}` | every module; approvals.js | Socrates reads root plus a scoped shadow; other schools read `schools/{id}/…`. |
| `joinApprovalsPending` | join.html (always **root**) | admin-joinapprovals.html reads it through `SOMAP.P()`, so for a non-Socrates school it looks in the wrong place. |
| `schools/{id}/joiningApplications/{year}` | JoiningService; `commitJoiningPayment` | Always under the scoped `schools/{id}` path, even for Socrates. This is good for the new feature. |
| `schools/{id}/joiningAdmissionsQueue/{year}` | JoiningService (unused) | |
| `schools/{id}/config/joiningSettings/{year}` | JoiningService | Already designed to hold `joiningFeeAmount` per school and year. Unused. |
| `students/{key}.joiningFormPayment` | approval and Edit Joining Form | The paid line on the student card. |

### 1.4 Year and class today

- `admission.html` uses `getWorkingYear()` from `Todashboardhtml/yearContext.js`. The `academicYear` field is read-only and always equals the working year.
- `belongsToWorkingYear()` shows a child when there is an enrollment for that year, or when the child's year is ≤ the working year. A child with `academicYear: 2027` is therefore **not** shown in 2026. Finance (`getRegistrationYear` in finance_math) uses the same explicit-year-first rule, so a 2027 child is not in 2026 finance.
- The class for later years comes from `resolveYearClass()` (finance_math L147). The year's enrollment wins; otherwise it uses the registered class plus the years since `createdAt`. Approval writes `enrollments/{year}`, so the joining year is always right.
- **Trap.** For Socrates, `createdAt` and `registeredAt` are the approval date (the "Date of Registration" field is hidden for Socrates). If a 2027 joiner were approved in **December 2026**, then in 2028 the class would be shifted by two years. The fix is a rule, not code: "Jiunge sasa" may only run on or after 1 January of the form's year. See step 10.

### 1.5 Roles

- **Staff profile:** `users/{emailKey}` with `role` and `schoolId` (empty means Socrates). The Worker's `resolveStaff()` (sms-worker/src/auth.js) reads the same.
- **Secretary:**
  - Worker record role `secretary` (workersadmission.html has "Katibu / Secretary").
  - `js/secretary_access.js` checks `secretary`/`katibu` and per-school `SECRETARY_DESKS` (only `socrates-school` is configured).
  - The hub cards are built in `renderCards()` in `secretaryhub.html`.
  - Secretaries are **blocked from approvals.html** (`guardAccess`).
- **Head teacher:** there is **no "head teacher" option** in workersadmission.html's role list. Existing code finds the head teacher from `years/{Y}/teachers_config/{workerId}.teacherType` (`head_teacher`), or from a profile role in `headteacher|head_teacher|headmaster…` (`js/inventory/inventory_core.js` `templateRoleKey`). The Teacher Dashboard is `workershtml/workersdashboard.html`, where hub cards plug in like `js/inventory/inventory_hubcard.js`.
- **Approver:** approvals.html allows only `role === 'admin'` of that school. Accountants and head teachers cannot approve there today.
- **Mawasiliano:**
  - `smshtml/sms.html` + `sms.js`; the tiles (`#vitTile`, `#adaTile`, `#prefoneTile`) are shown from `/me` (role, isHq).
  - Sending is allowed for `allowedRoles` (default admin, accountant, head_teacher).
  - SMS purposes are defined in `sms-worker/src/send.js` `PURPOSES`, which already include `invitation`.

### 1.6 The Ada / Matokeo link model (the model to copy)

- **Worker:** `https://somap-sms.somap.workers.dev`, with D1 `somap-sms` (plus `somap-certs` for PDFs).
- **Firebase is read-only** for the Worker, through a service account (`src/firebase.js`).
- **Public endpoints** (`GET /ada?k=`, `GET /r?k=`):
  - keys are 14 characters `[A-Za-z0-9]` (`KEY_RE`)
  - a wrong-key guard allows 20 fails per 10 minutes per IP hash (`report_guard`)
  - responses carry no-store/noindex headers
  - writes happen after the answer (`waitUntil`)
- Ada stores **a hash of the phone, never the phone**.
- **Crons:** daily at 01:00 UTC (cleanup) and every 10 minutes (`runDueBatches`, which **sends SMS from the server** for Vyeti). Draft reminders and the approval SMS can use the same mechanism.
- **Parent page pattern** (`ada/`):
  - an inline head script starts the fetch (CSP hash, one line)
  - `defer` scripts
  - a 9 KB crest
  - the PDF is built in the browser with jsPDF
  - a "Nakili" button for the account number already exists (`ada/ada.js` L254)

### 1.7 Fee data

- `shared/ada_fees.js` holds the 2027 Socrates figures for display only, including the NMB card: `NMB PLC / SOCRATES INVESTMENT LIMITED / 42810009574`. Nothing in it is Finance.
- Finance schedules come from `finance/{year}` config, `installmentPlans/{year}` and per-student overrides. If those are missing, `finance_math.js` falls back to a hard-coded `getConfig()`.
- **Remedial** is a separate manager in `dashboard.html` (about L3360): Class 4 and Class 7 only, default TSh 18,000/month, January–August, due on day 5, stored under `remedial/…`.
- **Transport:**
  - stops: `transportCatalog/{year}/stops` (`baseFee` per stop, via `TransportPricing.loadStopsForYear`)
  - assignments: `years/{year}/transportAssignments/{studentId}`
  - registry: `years/{year}/transportRegistry`
  - all handled by `transporthtml/transport.html`

---

## 2. What can be reused

- **The `/ada` and `/r` Worker pattern** (keys, rate limit, D1, public headers, cron sender, campaign/wallet accounting). The parent page skeleton and the NMB card come from `ada/`.
- **`shared/ada_fees.js`** for the information pages (fees per class, plans, remedial, transport bands, bank card), so there is one source of figures. It needs the small fixes listed in section 6.
- **approvals.html / approvals.js**:
  - the existing `sourceModule: 'joining'` label ("Joining Applications")
  - its `processApproval` switch
  - `commitJoiningPayment`, which already writes to the scoped `schools/{id}/joiningApplications/{year}/{id}`
  - `moveApprovalToHistory` with a locked school
- **The admission.html registration form and its submit path.** It already handles the duplicate check, the shifted-child check, uploads, `admissionsPending`, the `admission` approval and `joiningFormPayment`. "Jiunge sasa" only needs to pre-fill and lock fields, then use the normal submit.
- **The pushtoadmission.js idea** (a card plus pre-fill), rewritten for the new data. The file itself is dead.
- **`config/joiningSettings/{year}`**, the unused per-school, per-year slot for the joining fee (10,000).
- **Hub-card patterns**: `secretaryhub.html renderCards()` and `inventory_hubcard.js` on workersdashboard.
- **SMS shortening ladder** from `shared/vitambulisho_core.js smsFor` (shorten names, never the link).
- **`SomapIdCard.loadBrand`** for school crest, colour and contacts.

**Do not reuse as-is:**
- `js/joining-helpers.js`. `resolveSchoolId()` reads `localStorage 'somap_school'` and falls back to `'socrates'`, not `somap.currentSchoolId`/`socrates-school`. `queueJoiningApproval()` writes to **root** `approvalsPending` for every school. That is the same cross-school leak class fixed in approvals.js on 2026-08-28.
- The join.html approval path.

---

## 3. What is missing

1. A form store for applicants that never touches Firebase from a public page: D1 tables, Worker endpoints and a parent page `/fj/`.
2. Per-school, per-year form numbers (`SOC-FJ-2027-0001`).
3. NMB-reference uniqueness and duplicate-child matching.
4. Draft and reminder logic, and the automatic approval SMS (the Worker cron).
5. A bridge from D1 forms into the existing approvals.html queue, and from the approval back to the Worker.
6. An "Wamelipia fomu {year} — wanasubiri kuripoti" section and a **Jiunge sasa** button in admission.html.
7. Cards: Mawasiliano tile, Secretary desk card, Head Teacher card, plus the funnel counts.
8. The online form UI (6 steps), the information pages, and the new A4 PDF with QR.
9. Content and fees for schools other than Socrates. Only Socrates 2027 exists in `ada_fees.js`.
10. A way for the Worker to recognise a head teacher (see question Q4).
11. Secure storage for photos and medical certificates. Today's uploads go to a public, unsigned Cloudinary preset.

---

## 4. Recommended design, step by step

### 4.0 Where applicant data lives: **option (a), D1**, with office pages moving approved forms into Firebase

I recommend option (a) for four reasons:

- **Firebase is publicly readable without login** (finding of 2026-11-25). A form holds a child's date of birth, birth certificate number, health problem, photos and the parent's phone. In Firebase, all of that would be readable by anyone. D1 is private to the Worker.
- **The Worker's Firebase access stays read-only.** Giving the Worker a write path would put a service account that can write anywhere behind a public, unauthenticated endpoint. That is a large blast radius for a public page.
- **Firebase only receives data when a logged-in office user acts:** the approver approves, or the office clicks Jiunge sasa. Every Firebase write therefore goes through the same pages, `P()` scoping and approval checks as today. This protects Socrates and Finance.
- **It matches Ada, Matokeo and Vyeti**, so it uses one mental model and one Worker.

Proposed D1 tables, in a **new database `somap-fomu`** so that photos never compete with report cards:

- `fj_forms`:
  - `id`, `key` (14 characters, personal link), `school_id`, `year`, `form_no`, `status` (`started` → `draft` → `submitted` → `approved` | `rejected` → `joined`; also `expired`)
  - `source` (`office` | `shared` | `assisted`), `class`, the child's fields, the parent's fields, `choices` (JSON), `pledge_at`
  - `parent_phone` (E.164, **stored**; see Q15), `phone_hash`
  - `nmb_ref`, `nmb_ref_norm`, `paid_date`
  - `submitted_at`, `decided_at`, `decided_by`, `decision_note`, `reminders_sent`, `last_reminder_at`, `views`, `created_by`, `created_at`, `expires_at`
  - `UNIQUE(school_id, nmb_ref_norm)`
- `fj_files`: `form_id`, `kind` (`child_photo` | `parent_photo` | `medical`), `bytes` BLOB, compressed in the browser to about 80 KB (medical certificate PDF ≤ 1 MB).
- `fj_counters`: `school_id`, `year`, `last`. One statement does `UPDATE … SET last = last + 1 … RETURNING last`. D1 is single-writer SQLite, so two forms can never get the same number.
- `fj_shared`: shared-link keys per `school_id` and `year` (revocable), with `views` and `forms_started`.
- `fj_events`: a small funnel log (opened, draft, ref, approved, joined).

### Step 1: the office starts it (Way 1)

- Secretary, head teacher or admin open **Fomu ya Kujiunga → Tuma fomu mpya** from their card.
- They enter:
  - the child's first and last name
  - the **year** (fixed list from config, so 2027 only for now)
  - the **class** (fixed list from `CLASS_ORDER`)
  - the parent's phone
- The year and class are shown big for a second look.
- `POST /fj/create` (staff token) creates the D1 row and the personal key. The SMS goes out through the normal campaign path (purpose `fomu`), so it is counted against the wallet and shown before sending.
- Before creating, the office page checks the Firebase roster for a child already registered with the same name and phone, and warns (see 4.9).
- **Assisted mode:** "Jaza kwa niaba ya mzazi" opens the same form UI in the office browser with the staff token (`source = 'assisted'`, `filled_by = email`). The NMB reference is still required, and the SMS still goes to the parent's phone.

### Step 2: the parent opens the link

- `somapv2i.com/fj/?k=KEY` is a static page and talks only to the Worker (`GET /fj?k=`).
- **Information pages:** sections 1–10 as short icon cards:
  - Kuhusu shule
  - Wanaopokelewa
  - Muda
  - Chakula
  - Sare
  - Mahitaji
  - Mitihani na safari
  - Ada na punguzo 2027 (a class picker, pre-set to the child's class, showing only that class's plans)
  - Jinsi ya kulipa (NMB card)
  - Usafiri (fare bands with a stop search)
- A sticky "Jaza fomu" button sits at the bottom.

### Step 3: "Jaza" asks first for the NMB reference (Way 1)

- The NMB card comes first: account number large, **Nakili** button, "Andika jina la mtoto kwenye slip".
- Then two boxes:
  - "Namba ya kumbukumbu ya NMB"
  - "Tarehe uliyolipa"
- The Worker normalises the reference (upper case, spaces and dashes removed) and refuses it if it already exists for that school, in any year. The message is: "Namba hii ya kumbukumbu imeshatumika kwenye fomu nyingine. Piga {katibu} {simu}."
- I propose one gentle reminder SMS if a Way 1 link is opened but not paid after 2 days (see the cost table).

### Step 4: the parent fills the 6 steps

- One step per screen, with a progress bar "Hatua 2 kati ya 6".
- Autosave to D1 on every "Endelea", so nothing is lost on a slow phone.
- Field list exactly as in the prompt:
  - Gender buttons map to `Male` / `Female` for registration.
  - The age is computed from the date of birth.
  - The age warning uses **age on 1 January of the form year** (Q10). Chekechea is 2–5, Darasa la 1 is 5–7.
- Photos are compressed on the phone before upload, so they stay small on slow networks.

### Step 5: the form goes to the approvals screen the approver already knows

1. **"Tuma"** sets the D1 status to `submitted` and assigns `form_no` (Q8 covers when the number is given).
2. **Mirror into Firebase.**
   - A small new add-on file, `fomu_sync.js`, is loaded by approvals.html. It is started from `loadAllData()`, like `runSpecialPlanAutoReview()`. admission.html and the cards also load it.
   - It calls `GET /fj/office/pending` with the staff token.
   - For each new form it writes `approvalsPending/fj_{formId}` with a transaction (create-if-absent, idempotent) through the school's own `P()`:
     - `sourceModule: 'joining'`
     - `modulePayload: { online: true, formId, formNo, schoolId, year }`
     - `amountPaidNow: 10000`, `paymentMethod: 'NMB'`, `paymentReferenceCode`
     - `studentName`, `className`, `forYear`, `parentContact`
   - It writes only this summary. No photos, no health details.
3. **Detail modal for online forms.** The existing modal gets one extra block:
   - **YEAR** and **CLASS** in large type
   - form number, deposit date, "Fungua fomu kamili" (read through the Worker)
   - a duplicate warning if any
4. **Approve.** `commitJoiningPayment` gets **one new branch** for `modulePayload.online`. The old branch is untouched.
   1. It calls `POST /fj/office/decide` (`approved`, approver name, remark for section 14). This is idempotent.
   2. It writes the minimal waiting record `schools/{schoolId}/joiningApplications/{year}/{formId}` (`status: 'paid_form_issued'`, `formNo`, names, gender, DOB, class, year, parent name and phone, `nmbRef`, `approvedAt`/`approvedBy`). It uses `modulePayload.schoolId`, locked once, never ambient `P()`.
   3. If either step fails, it throws and nothing moves to history. A re-approve repeats safely.
5. **Reject.** `rejectSelectedRecord` gets the same hook, `decide('rejected', reason)`:
   - the reference is released
   - the form goes back to "weka namba ya kumbukumbu"
   - one SMS goes out (draft S5 below)

### Step 6: waiting page

- `status = submitted`: the page shows the whole form read-only with a calm banner: "⏳ Inasubiri uthibitisho wa malipo. Tunahakikisha namba yako ya NMB. Utapata SMS ikithibitishwa."
- The Pakua button is visible but disabled.

### Step 7: approval SMS and download

- `decide('approved')` queues the SMS. The Worker sends it through `waitUntil` immediately, with the 10-minute cron as a fallback.
- **The PDF is built in the browser from the D1 data** (like Ada), so it is always the same and costs no storage.
- **Office copies:**
  - Secretary, head teacher and admin download from their card, through the same builder with the staff token.
  - "The school keeps its copy": on Jiunge sasa, the PDF is uploaded as the student's existing `joiningLetterUrl`, so it sits on the student record like any other document.

### Step 8: numbering

- `SOC-FJ-2027-0001` comes from `fj_counters`, per school and year, in D1 (see 4.0).
- The school code is `SOC` for Socrates. Other schools need a code (Q7).
- The number is printed on the PDF and shown in every list, approval and card.

### Step 9: approved children wait in admission.html

- A new section above the student list: **"Wamelipia fomu {year} — wanasubiri kuripoti"**.
- It reads `schools/{id}/joiningApplications/{workingYear}` **and** `{workingYear+1}`, `status = paid_form_issued`, `online = true`.
- It shows name, class (large), form number, NMB reference and approved date.
- Nothing is written to `students/`, `years/`, `enrollments/` or finance until Jiunge sasa. A 2027 joiner therefore **cannot** appear in 2026 lists or 2026 finance. I grepped: no finance or roster code reads `joiningApplications`.

### Step 10: Jiunge sasa on day one

**When the button works.** Only when the working year equals the form's year **and** today (Tanzania time) is on or after 1 January of that year. Otherwise it is greyed out with "Badilisha mwaka wa kazi kuwa 2027" or "Inafunguka 1 Januari 2027". This closes the trap described in 1.4.

**What it does:**
- It fetches the full form from the Worker and opens the **existing** Student Registration modal.
- **Pre-filled:**
  - first, middle and last name
  - gender (Male/Female)
  - date of birth, birth certificate number
  - class, residential address
  - primary parent name, contact and relationship
- The year is already locked to the working year.
- **Joining Form Payment is pre-filled and locked:**
  - amount 10,000
  - reference `NMB {ref}`
  - received by `NMB · {formNo}`
  - method `bank`
  - paid date = deposit date
- Photos and the medical certificate are pulled from the Worker and uploaded through the page's normal `uploadMaybe` path, so the record looks like every other child's.
- **Fee per year and payment plan:** pre-fill the plan from the parent's choice. The fee per year rule depends on Q13 (whether a discount plan is applied).

**On submit:**
- The normal flow runs: duplicate check, shifted check, `admissionsPending`, then the `admission` approval.
- `modulePayload.joiningFormId` is added. When `commitAdmissionApproval` finishes, a small post-step:
  - marks `joiningApplications/{year}/{formId}` as `admitted` with the `studentKey`
  - tells the Worker `joined`
- After that the child is an ordinary student: Confirm, Edit, Edit Joining Form, Delete.

### 4.9 Double protection

1. **One NMB reference, one form.** D1 `UNIQUE(school_id, nmb_ref_norm)` across all years. At approval, `fomu_sync.js` also checks the reference against existing `students/*.joiningFormPayment.reference` and the year's `joiningApplications`.
2. **One child per year, one form.**
   - **Strong match:** same school and year, same date of birth, same normalised parent phone, and the same first name or last name.
     - **Office-started (Way 1):** block, and show the existing number "Fomu ipo tayari: SOC-FJ-2027-0003".
     - **Shared link (Way 2):** do not show the match on the public page. Re-send the existing personal link **only to the phone already on file**.
   - **Possible match:** same name and date of birth with a different phone, or same phone with a similar name. Allow the form but flag it in red for the approver.
3. **Never charged twice.**
   - Jiunge sasa locks the joining-fee fields to the paid record.
   - A **plain "Register Student"** in admission.html that matches a waiting child (name + DOB, or name + phone) warns "Mtoto huyu ana fomu SOC-FJ-2027-0004 iliyolipiwa. Tumia Jiunge sasa" and does not take a second fee.
   - When the office starts a form, it warns if the child is already a registered student.

### 4.10 Who gets the card

- **Mawasiliano tile `#fomuTile`:** shown when `/me.role ∈ {admin, accountant}` or `isHq`, for every school whose form content exists for that year.
- **Secretary desk card:** a "Fomu ya Kujiunga" card next to Mahafali, Preform One and MAU, with counts: sent / waiting approval / approved / joined.
  - It is driven by the school having form content, so it is not hard-coded to Socrates.
  - It never opens approvals (the secretary block stays).
- **Head Teacher card** on `workershtml/workersdashboard.html`, in the inventory hub-card pattern.
- **Help contact:** the Worker reads `years/{y}/workers` (else `workers`) for an active worker with role `secretary`/`katibu` and no past `exitDate`, and stores the name and phone on the form at creation. The parent page never reads Firebase. If there are two secretaries, see Q5.

### 4.11 Way 2: the open invitation from Mawasiliano

- **Shared link:** `somapv2i.com/fj/?s=KEY` (14 characters, one per school and year, revocable from the admin page).
- Because the link is the same for everyone, it goes into the **normal Mawasiliano message body**. The existing "Wapokeaji" choices, the count before sending and the wallet check all work unchanged. I propose a new SMS purpose `fomu` so the funnel can count invitations.

**Flow:**
1. The visitor reads the information pages and taps Jaza. No reference is asked.
2. They enter the year, class, child's names, date of birth and their phone.
3. The Worker creates the row (`source = 'shared'`) and sends the personal link SMS (S1b).
4. **The page then says "Tumekutumia SMS. Endelea kwa kiungo kilichokuja kwenye simu yako."**
   - I recommend the form **continues only via the personal link**. That is the phone check: a fake phone never gets the link.
   - On the same device, the page may keep going with a short-lived device token, but the form only reaches approvals after the personal link has been opened at least once (Q12).
5. They fill all 6 steps. At Pakua or Tuma the page says "Ili kupakua fomu, lipia TSh 10,000 NMB …", with the NMB card and the reference box.
6. **Hifadhi rasimu** keeps the form as a draft.

**Draft reminders (Worker cron):**
- **R1:** 48 hours after the draft was saved.
- **R2:** 5 days after R1 (day 7).
- Sent only between 09:00 and 18:00 Tanzania time, never if a reference has been entered, and never more than 2 per form.
- After that the form waits until the link expires (Q11).

**Stopping spam on the open link:**
- Per IP hash: at most 5 new forms an hour and 15 a day.
- Per phone: at most 2 personal-link SMS a day, and at most 4 open forms per year.
- Per shared link: a daily cap on new forms (default 150), plus the school's existing `dailyLimit` on SMS.
- A hidden honeypot field, and a minimum fill time of 8 seconds before "Endelea".
- The wrong-key guard is shared with `/r` and `/ada`.
- Optional **Cloudflare Turnstile** on the first screen only (one small script; I recommend it if spam appears).
- The secretary or HQ sees "fomu mpya leo" and can revoke the shared key with one tap.
- Personal-link SMS are paid from the school wallet, so the caps also protect the balance.

### 4.12 SMS cost per way (all drafts are 1 SMS part each, GSM-7)

| Message | Way 1 (office) | Way 2 (shared) |
|---|---|---|
| Invitation | 0 | 1 per recipient phone (all Socrates parents ≈ 617 phones, from Ada on 5 Dec) |
| Personal link | 1 | 1 per form started |
| Reminders (no reference) | 0–1 (proposed) | 0–2 |
| Approval "Pakua" | 1 | 1 |
| Rejected / reference not found | 0–1 | 0–1 |
| **Per form, usual / maximum** | **2 / 4** | **2 / 5** |

- With a balance of **419**, an invitation to all parents (≈ 617) needs a top-up of at least about 200, **plus** room for the forms that follow. I suggest topping up to at least 900.
- The admin page shows "SMS {n} zitatumika · salio {b}" before Tuma, as Ada does.

### 4.13 The funnel (where the admin sees it)

`GET /fj/office/summary?school&year` feeds the Mawasiliano tile page, and the Secretary and Head Teacher cards (short version). It shows:

- invitations sent (campaigns with purpose `fomu`)
- shared-link opens
- forms started
- drafts with no reference
- references entered, waiting approval
- approved
- rejected
- joined
- the average time to approval

### 4.14 Approval delays

- **After 24 hours waiting:** one digest SMS a day to the school's admin(s): "Socrates School: Fomu 3 za kujiunga zinasubiri uthibitisho wa NMB." It costs 1 SMS a day, only when something is waiting. The phone comes from the worker or user record (Q6).
- **After 48 hours:** amber "Imechelewa" on the Secretary and Head Teacher cards, with the count.
- **For the parent:**
  - at first: "kawaida ndani ya saa 24 za kazi"
  - after 72 hours: "Samahani kwa kuchelewa. Piga {katibu} {simu}."
- **Who may approve:** I recommend the **school admin in approvals.html** (unchanged rule). Section 14 then prints the approver's name and title. Head teacher remarks: Q3.

### 4.15 Year and class safety (the most important fields)

- Both are fixed lists, never typed.
- They are shown big at step 1 with the tick "Nimehakikisha darasa na mwaka".
- They are repeated big in the summary, the waiting page, the approver modal, the waiting list and the Jiunge sasa modal.
- The registration year is always the locked working year, and Jiunge sasa refuses a mismatch.
- The class goes into `enrollments/{year}` at admission approval, so `resolveYearClass` never guesses.

### 4.16 The PDF layout (A4, clean and modern, not the Word copy)

1. **Header band (navy):** crest on the left; school name, REG. NO. EM.18066, P.O. Box, phones and email; on the right the **form number** big in gold and a **QR** to `somapv2i.com/fj/?k=…`. Title "FOMU YA KUJIUNGA NA SHULE – 2027".
2. **Ribbon:** big "DARASA: Darasa la 1 · MWAKA: 2027", with a status stamp "IMETHIBITISHWA" (green) or "RASIMU – HAIJATHIBITISHWA" (grey watermark, used only for office previews).
3. **Box: Mtoto.** Child photo top right. Names in three columns, gender, date of birth and computed age, birth certificate number, residence.
4. **Box: Afya.** Yes/No. The problem stated, and "Cheti cha daktari: kimeambatishwa ✓". The certificate itself is not printed, for privacy.
5. **Box: Mzazi / Mlezi.** Parent photo. Names, relationship, date of birth or age, phones, residence, mwenyekiti/mtendaji.
6. **Box: Chaguo.** Transport (stop and band), payment plan with its amounts for the class, remedial, tracksuit and uniform. Small print: "Chaguo hizi zitathibitishwa na ofisi".
7. **Box: Malipo.** The NMB card (bank, account name, number) and the line "**Ada ya fomu: TSh 10,000 imelipwa — Ref {ref} · {date}**".
8. **Box: Kiapo.** The pledge text with the parent's name, "Nimekubali ✓" and the date/time (instead of a signature).
9. **Box: Ofisi (section 14).** "Nimeridhia / Sijaridhia", approver name, title and date, and a dashed **MUHURI WA SHULE** square.
10. **Footer:** "Socrates Pre and Primary School – Fomu ya Kujiunga 2027 | Ukurasa x kati ya y", and "Imetolewa na SoMAp".

- Usually 2 pages.
- The look is navy and gold only. No rainbow colours.
- A QR library (for example `qrcode-generator` from cdnjs) is the only new dependency.

### 4.17 Snippe later (designed in, switched off)

> **Build decision (Step 2, decision 11):** no PIN prompt is built. The first version is NMB reference only. Nothing below exists in code yet; it records where Snippe would plug in:
> - **Worker:** a new `src/pay/` module called from `POST /fj/submit` in `sms-worker/src/fomu.js`, in place of the manual NMB reference.
> - **Parent page:** a second button in the payment step of `fj/fj.js`.
> - **Approval:** the same `/fj/office/decide` route, so numbering, the SMS and the Firebase record do not change.

- **Worker module `src/pay/index.js`** with one adapter interface:
  - `startPayment({formId, phone, amount, ref})`
  - `checkStatus(paymentId)`
  - `verifyWebhook(rawBody, headers)`
- **`src/pay/snippe.js`** implements it once the account and API docs exist. I have not seen Snippe's API, so nothing is assumed.
- **Settings:**
  - `PAY_LIVE = "false"` in wrangler vars
  - secrets `SNIPPE_API_KEY`, `SNIPPE_WEBHOOK_SECRET` (Worker secrets only, never in the repo)
  - a per-school switch `pinEnabled` in D1
- **The parent page** shows "Lipa 10,000 kwa PIN" only when `GET /fj` returns `pinEnabled: true`. The page does not change when it is turned on.
- **A confirmed Snippe payment** fills `nmb_ref` with the settlement reference and `method = 'snippe'`. It still goes to approvals, marked "Imethibitishwa na Snippe" for a one-click approve (Q16).

---

## 5. Risks to Socrates data and Finance

1. **approvals.js is sensitive.** The change should be limited to one new branch in `commitJoiningPayment` and one hook in reject, both using a **locked** `modulePayload.schoolId`, never ambient `P()`. That avoids repeating the 2026-08-28 drift bug. `commitAdmissionApproval` only gets a post-step that touches `joiningApplications`, never `students/`.
2. **Socrates legacy paths are not touched.** The waiting list lives under `schools/{id}/joiningApplications`. The students and enrollments that Jiunge sasa writes go through the existing admission code path unchanged.
3. **Year leakage.** It cannot happen before Jiunge sasa, because nothing is written to rosters. The real danger is approving admission in December for a January joiner (the class shift in later years). The date gate in step 10 stops it.
4. **Finance.** The joining fee is never in fee ledgers (verified). Nothing is written to `feesStructure`, `installmentPlans`, `finance`, `transportCatalog` or `remedial`. Choices are stored in D1 only.
5. **Privacy.** Firebase is publicly readable. Do not mirror health details, birth certificate numbers or photos into `approvalsPending` or `joiningApplications`. They enter `students/` only at Jiunge sasa, which is exactly what happens for every child today.
6. **Legacy public writer.** `join.html` lets anyone write to root `joinApprovalsPending` and approve straight into `students/`. Once the new link is live, the "Admissions" links on index/login should point to the new shared link, and join.html should be retired (Q14). Until then it is a second way in that skips the joining fee.
7. **Dead or unsafe helpers.** Do not wire `js/joining-helpers.js` or `pushtoadmission.js`, because of the root `approvalsPending` and the `'socrates'` fallback.
8. **SMS wallet.** The caps in 4.11 also protect the balance.
9. **D1 location.** It is in Western Europe, at about 0.4 s per query from Dar es Salaam. The parent page must do **one** round trip on load (as `/ada` does), and autosave must run in the background.
10. **Photos.** Storing them in D1 makes the new database grow by about 0.2–1.2 MB per form. That is fine for hundreds of forms. Move to R2 if it gets tight.

---

## 6. Mismatches found

### 6.1 Paper form vs `shared/ada_fees.js` (2027)

Every amount matches:
- 6 instalments (2–3, 5)
- 4 instalments (4, 6, 7)
- remedial 50/30/30/10 = 120,000
- monthly 34/38/47/62/73k with months 1 and 7 doubled
- mara 2
- early 619/754/794k
- graduation 10k (45k for Pre-Unit, 6, 7)
- all transport bands and stops

The differences:

1. **"Kulipa yote mapema" for Chekechea, Pre-Unit and Darasa la 1.** The form shows 408,000 / 456,000 / 564,000 with **no deadline**. `ada_fees.js` has `early: null`, so the Ada page does not offer it at all. You need to give a deadline (Q9).
2. **Girls' uniform contents.** The form says "(sweta, shati, **suruali**, sketi na kofia)". `ada_fees.js` leaves out "suruali".
3. **`atSchool` list:** "Fomu ya kujiunga 10,000" and the uniforms are shown on the live Ada page under the heading **"Yanayolipwa shuleni"** (`ada/ada.js` L192). That is now wrong: there is no cash at school, and the form is paid at NMB.
4. **`ada/ada.js` L203:** "Fika shuleni upate fomu na nakala ya ada." Now wrong, because the form comes by SMS.
5. **Transport distance labels** ("1 KM", "1.5 KM" … "Nje ya maeneo haya") are on the form but not in `ada_fees.js`. This is cosmetic, but the online form needs them for the "kituo" picker.
6. **"Chekechea".** `ada_fees.js` maps Chekechea = **Baby Class + Middle Class**, and Pre-Unit separately. That matches the fee tables. But section 2.1 of the paper form says "Chekechea (Nursery)", while SoMAp's `canonYearClass` turns any "nursery" into **Pre Unit Class**. There is no "Nursery" class in SoMAp, so the online form must use Baby / Middle / Pre Unit only.
7. **SoMAp classes with no fee line on the form:** none. All 10 classes in `CLASS_ORDER` are covered. (admission.html lists them in the order Baby, **Pre Unit, Middle**, which is cosmetic.)

### 6.2 Payment plans per class vs SoMAp (for the "Baadaye" automation; nothing to change now)

| Form plan | SoMAp `paymentPlan` value | Problem |
|---|---|---|
| kwa mwezi | `monthly` | OK. The fallback has 10 payments Jan–Oct, with Jan and Jul doubled. |
| mikupuo 6 | `6-instalments` | OK for classes 1–3 and 5. |
| mikupuo 4 (4, 6, 7) | **no option in the registration form** | The fallback `getConfig()` gives **Class 6 six instalments** (`class6` weights). The 2027 form says Class 6 is a 4-instalment exam class. |
| mara 2 | `2-instalments` | The fallback windows are **Jan 1–10 and Jul 1–5**. The form says **"kabla ya Januari + kabla ya Mei"** for 4, 6 and 7. |
| lipa yote mapema | `yearly` ("Full Year at Once") | The fallback only recognises "full", so `yearly` falls back to the class instalments. This only matters if `installmentPlans/2027` is missing. **To verify** when 2027 Finance is set up. |

The fallback is used only when no `installmentPlans/{year}` or custom schedule exists. This is a warning for setting up 2027 Finance, not something this feature should change.

### 6.3 Remedial

| | Today (dashboard Remedial manager) | 2027 form |
|---|---|---|
| Classes | 4 and 7 only | 4, **6** and 7 |
| Price | TSh **18,000**/month, Jan–Aug, due on day 5 (the bank-audit engine also uses 18,000) | TSh **10,000**/month, paid as **4 instalments** 50/30/30/10 |

### 6.4 Joining fee in SoMAp vs the form

| Place | Today | Form |
|---|---|---|
| `admission.html` default amount | **7,000** | 10,000 |
| Reference placeholder | "MPESA-1234" | NMB reference |
| Method options | no NMB option | NMB |
| `newapplications.js` (orphan) | "Mpesa Lipa Namba 13768688" | NMB |

`config/joiningSettings/{year}.joiningFeeAmount` already exists as the per-school, per-year place for the joining fee.

### 6.5 Every CRDB mention that tells staff or parents where to pay (change to NMB)

1. `workershtml/secretary/secretaryhub.html` L227: the NO CASH banner, "…akaunti ya benki ya shule (CRDB)…"
2. `workershtml/secretary/secretaryhub.html` L511: Preform One card, "🚫 NO CASH — malipo ni kupitia benki (CRDB) tu."
3. `js/secretary_duties.js` L623: Preform One debtors PDF, "…akaunti ya benki ya shule (CRDB)…"
4. `js/secretary_duties.js` L826: the NO CASH popup text.
5. `js/secretary_duties.js` L875: the NO CASH acknowledgement tick box.

These texts are also shown for **MAU and MAP** (other schools). See Q2 on whether they also bank with NMB.

**Not payment instructions, so leave them as they are:**
- salary bank lists in `financehtml/payroll.html` and `workershtml/workersadmission.html`
- the letters acronym lists
- the `multischool.html` placeholder

**Needs a separate decision:** the Bank Audit module (`Tofinancehtml/bank-audit-analyzer.html` default "CRDB", `Tojs/bank-audit/bank_audit_crdb.js`) reads CRDB statements. If Socrates fees now land at NMB, an NMB statement reader is needed to match NMB references automatically (Q17).

### 6.6 Things in the paper text that the online form fixes

- The N/B line "Malipo haya yatafanyika shuleni" is replaced by the NMB wording in your appendix.
- Section 10.3 says uniforms and tracksuits are "Malipo Yanayolipwa Shuleni". There is no cash at school, so you need to say how they are paid (Q1).
- Sections 11 and 12 are replaced by the split fields: three names, gender, date of birth.

---

## 7. Questions to answer before I build

1. **Uniforms and tracksuit:** how are they paid now (NMB, same account? a different item code?) and who hands them out? Until you answer, the form only records the choice.
2. **MAU and MAP:** do they also pay to NMB (which account?), or do they keep CRDB? This decides whether the 5 CRDB texts become NMB everywhere or per school.
3. **Who approves:**
   - Keep the school **admin** in approvals.html, with section 14 printing the approver's name? (I recommend this.)
   - Or should the head teacher approve, or add a remark? Head teachers cannot open approvals.html today; `workershtml/headteacherapprovals.html` exists and could hold a remark step.
4. **Head teacher identity:**
   - workersadmission.html has **no Head Teacher role**. Today the head teacher is found from `teachers_config.teacherType = head_teacher`.
   - Should I add "Mkuu wa Shule / Head Teacher" to the worker role list, or use `teachers_config`?
5. **Help contact:** if a school has two secretaries, whose name and phone go in the SMS and on the page? And if it has none, should it fall back to the head teacher or the school phone?
6. **Approver reminder:** may the Worker send the daily "fomu zinasubiri" SMS (1 SMS, only when forms wait over 24 hours), and to which phone(s)?
7. **School code** for numbers in other schools (`SOC` for Socrates; MAU/MAP and others?). Should the counter start at 0001 each year?
8. **When does a form get its number?** I recommend at **Tuma** (reference entered). Rejected forms then keep their number, marked "IMEKATALIWA". The other option is at approval, so there are no gaps.
9. **Deadline for "kulipa yote mapema"** for Chekechea, Pre-Unit and Darasa la 1 (the form gives none). 15 December like the others?
10. **Age check:** age on which date: 1 January 2027, or the day the form is filled? Is the warning only a warning, or should it block?
11. **Link life:**
    - Unpaid drafts expire on… (I suggest 31 March of the form year).
    - Approved forms stay downloadable until… (I suggest 31 December of the form year).
12. **Way 2 phone check:** must the parent continue only through the personal SMS link (strongest), or may they keep going on the same phone and simply receive the SMS as a backup?
13. **Discount plans at Jiunge sasa:** if a parent chose "lipa yote mapema" (619k instead of 719k) or "mara 2" (690k), should Jiunge sasa pre-fill the **class fee** and leave any discount to the accountant through paymentedits and approvals (which keeps the special-plan compliance rules)? I recommend this.
14. **join.html (old public form):** after go-live, should "Admissions" on index.html and login.html point to the new shared link, with join.html retired? Is anything still pending in `joinApprovalsPending` or `joiningApplications`? (I could not read live data; a read-only check comes first.)
15. **Storing the parent's phone:** unlike Ada (hash only), the form must keep the phone to send reminders and the approval SMS. Is that OK? It would sit in private D1, not Firebase.
16. **Snippe:** should a payment confirmed by Snippe still wait for a human approval (my recommendation for the first term), or approve itself?
17. **Bank audit:** do you want an NMB statement reader later, so approvers can match NMB references automatically?
18. **Other schools:** you said all schools, but only Socrates has 2027 form text, fees and bank details. Should the tiles stay hidden for a school until its content is entered, or should I build a small content editor for admins?
19. **Joining fee 10,000:** confirm it is the same for every school, or should it come from each school's `config/joiningSettings/{year}`?
20. **Remedial and Class 6:** confirm Class 6 takes remedial in 2027 and is a 4-instalment class, so it is set right when 2027 Finance is configured (separately from this feature).

---

## 8. Draft SMS (one part each, starting with the school name)

Lengths were counted with a 14-character key (`somapv2i.com/fj/?k=AbCdEfGh123456`). Names longer than about 30 characters are shortened (first and last name only, then first name only); the link is never shortened.

| # | Use | Text | Characters |
|---|---|---|---|
| S1 | Office link (Way 1) | `Socrates School: Jaza fomu ya kujiunga ya NEEMA MOLLEL Darasa la 1 2027 hapa: {kiungo} Msaada: Rehema 0689649822` | 137 (148 with a long name and "Katibu") |
| S1b | Personal link after the shared link (Way 2) | `Socrates School: Fomu ya kujiunga ya NEEMA Darasa la 1 2027: {kiungo} Lipa 10,000 NMB 42810009574 kwa jina la mtoto.` | 141 |
| S2 | Approved | `Socrates School: Fomu ya NEEMA MOLLEL imethibitishwa. Pakua hapa: {kiungo}` | 99 |
| S3 | Draft reminder (R1/R2) | `Socrates School: Fomu ya NEEMA bado haijalipiwa. Lipa 10,000 NMB 42810009574 kwa jina la mtoto, kisha weka Ref hapa: {kiungo}` | 150 |
| S4 | Invitation (Mawasiliano) | `Socrates School: Unataka kuleta mwanao mwingine au mtoto wa jirani 2027? Pata fomu ya kujiunga hapa: somapv2i.com/fj/?s={KEY}` | 125 |
| S5 | Reference not found (rejected) | `Socrates School: Namba ya kumbukumbu ya fomu ya NEEMA haijaonekana NMB. Ingia tena uhakikishe: {kiungo} Msaada 0689649822` | 146 |

- Adding the full NMB card and help line to S1 makes it 164 characters, which is 2 SMS. So S1 carries the help contact, and S1b and S3 carry the account number.
- The full NMB card is always on the page and on the PDF.
- Tests may go only to 0686828732, never to parents or staff.

---

## Baadaye (not now)

These are proposals only. Nothing below is built in this step, and no 2027 figures go into Finance.

### Transport

- **Today:**
  - stops: `transportCatalog/{year}/stops` (`baseFee`)
  - a child's stop: `years/{year}/transportAssignments/{studentId}` (`stopName`, morning/evening route)
  - registry: `years/{year}/transportRegistry`
  - all set by hand in `transporthtml/transport.html`
  - the debt engine is `transporthtml/modules/transport_debt_engine.js`, shared with the driver hub (keep in sync)
- **Proposal:** the form stores `{usafiri: yes/no, kituo, band}` in D1. When the child is admitted, the waiting record carries the choice. transport.html shows a "Wanaosubiri usafiri (kutoka fomu)" chip, and one click creates the assignment **through the existing transport approval guard**. Never write automatically.
- **What could go wrong:**
  - The form's stop names (ada_fees bands) and `transportCatalog` stop ids/names differ. That needs a one-time name map.
  - Fares come from the catalog, never from the form.
  - The transport debt start month must be the reporting month, not January (the same lesson as Shifted Kids).

### Payment-plan automation

- **Today:**
  - `paymentPlan` and `feePerYear` are typed at registration.
  - Plans come from `installmentPlans/{year}`.
  - Overrides are in `studentOverrides/{year}`, `finance/{year}/studentPlans` and `finance/{year}/studentCustomSchedules` (written by paymentedits.html after Finance Config approval).
  - The special-plan compliance and year-end fee rules sit on top.
- **Allowed per class (from the form):**

| Classes | Plans |
|---|---|
| Baby, Middle, Pre-Unit, Class 1 | monthly, mara 2, yote mapema |
| Class 2, 3, 5 | monthly, mikupuo 6, mara 2, yote mapema (before 15 Dec) |
| Class 4, 6, 7 | mikupuo 4, mara 2, yote mapema (before 15 Dec), plus remedial |

- **Proposal:** at Jiunge sasa, pre-fill the plan from this table. Send any discounted plan (mara 2 or yote mapema amounts) as a **Finance Config approval request**, never a live write.
- **What could go wrong:**
  - There is no `4-instalments` value.
  - The Class 6 fallback is 6 instalments.
  - The mara 2 windows differ for classes 4, 6 and 7.
  - A discount without a deadline breaks the special-plan compliance logic.

### Remedial

- **Today:** the `dashboard.html` Remedial manager covers Class 4 and 7 at 18,000 × Jan–Aug, under `remedial/…`.
- **2027 needs:** Classes 4, 6 and 7, 4 instalments of 50/30/30/10k. That is a change to the Remedial manager's settings for 2027, done by Finance.
- **Proposal:** the form records "remedial: yes" (automatic for 4, 6 and 7). The Remedial manager lists the child after admission like any other.

### Uniforms and tracksuit

- **Today:** SoMAp has no uniform sales module. "Clothing / Remedials" appears only as an "other" receipt category (`Tofinancehtml/receipt.html` L604). Bank audit can add a new payment purpose ("Uniform").
- **Proposal:** the form stores the size and choice. A later small "Sare" list (order → paid at NMB ref → handed out) depends on your answer to Q1.

### Health

- **Today:** "Medical Documents (if applicable)" in registration uploads to Cloudinary as `students/{key}.medicalDocsUrl`, shown as the "Medical Docs" link on the card. There is no health-problem text field on the student record.
- **Proposal:** at Jiunge sasa, the doctor's certificate becomes `medicalDocsUrl` (the existing field), and the problem text goes into a new optional `healthNote`.
- **What could go wrong:** Cloudinary URLs are public. A signed or private store would be better for medical files (see risk 5).

### Snippe PIN prompt

Covered in 4.17: one adapter, switched off by default, with secrets only in Worker secrets and no change to the pages when it is switched on.
