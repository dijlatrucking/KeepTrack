# KeepTrack

Loads, paperwork and pay for a dispatch service and the carriers it works for. A Spartan Groups LLC service.

**Who sees what**

| Role | Sees | Can do |
|---|---|---|
| Owner | Everything, every carrier | Add carriers, add people by Gmail, invite carrier admins and dispatchers, assign dispatchers to carriers, book loads, approve docs, mark fees paid |
| Dispatcher | Only the carriers the owner assigns (or all) | Book loads (rate + fee), update status, approve/reject driver docs, answer truck requests |
| Carrier admin | Only their own company, full money breakdown | Add drivers by Gmail, remove drivers, set driver pay, add/remove trucks, document vault with search, request loads/lanes, issue paystubs |
| Driver | Only their own loads, uploads and paystubs (never rates or fees) | Mark picked up / delivered, photo-upload BOLs, PODs and receipts |

Paperwork flows up: driver uploads → dispatch approves → carrier admin and owner see it.

## Stack

Plain HTML/CSS/JS (no build step) on Firebase: Authentication (Sign in with Google only) and Cloud Firestore, all on the free Spark plan. Scans are shrunk in the browser and stored in Firestore (`docFiles`), so Cloud Storage is not required. Security lives in `firestore.rules` (`storage.rules` is only needed if Storage is turned on later).

## One-time setup (can all be done from a phone browser)

1. **Firebase console → project KeepTrack**
   - Add app → Web → nickname `KeepTrack` → Register. Copy the `firebaseConfig` values into `js/firebase-config.js`.
   - Authentication → Sign-in method → Add new provider → Google → Enable → pick a support email → Save.
   - Firestore Database → Create database → production mode.
   - (Optional, later) Storage → Get started. Not needed: scans are saved in Firestore.
2. **Paste the security rules**
   - Firestore Database → Rules → replace everything with `firestore.rules` → Publish.
   - (Only if Storage is on) Storage → Rules → paste `storage.rules` → Publish.
3. **Put the site online with GitHub Pages**
   - GitHub repo → Settings → Pages → Source: Deploy from a branch → `main` / root → Save.
   - Firebase → Authentication → Settings → Authorized domains → add `dijlatrucking.github.io`.
4. **Make yourself the owner** (only needed once)
   - Sign in on the site with Google (you'll land on "Almost in"). Then Firebase → Authentication → Users → copy the **User UID** next to your Gmail.
   - Firestore → Start collection `users` → Document ID = your UID → fields: `role` (string) `owner`, `name` (string) your name, `email` (string) your email.
   - Sign in on the site. You're the owner.
5. **Start using it**
   - Carriers → add your own company, then client carriers (set each one's dispatch fee %).
   - Accounts → **+ Add a person** with their Gmail address (carrier admins, dispatchers, drivers). They tap **Sign in with Google** with that Gmail and they're in.
   - Or they sign in with Google, then use an invite code, or **Request access**: they show up under Access requests (and on Overview), and one tap approves them. Approving a carrier creates the company too.
   - Carrier admins add their own drivers by Gmail (Drivers & trucks → Add driver).

## Signing in with Google

Sign in with Google is the only way in, like Dijla Ops:

- **Adding someone:** the owner (Accounts → + Add a person) or a carrier admin (Drivers & trucks → Add driver) enters their Gmail address. Nothing to send but a heads-up: the first time they tap **Sign in with Google** with that Gmail, their account is made with the role and carrier you picked. An invite made for a Gmail address only works for that Gmail.
- **A Google account nobody added** lands on an "Almost in" screen: they can type an invite code, or request access. They can't see anything else.
- There are no usernames or passwords. Accounts made before Google sign-in (with a username) can't sign in any more: add those people again by Gmail.

## Data model

- `users/{uid}`: name, email, role, carrierId, (dispatcher) assignedCarriers[] / allCarriers, (driver) payType, payRate, truckId
- `carriers/{id}`: name, mc, dot, phone, feePercent
- `trucks/{id}`: carrierId, unit, type, vin, plate, regExpires
- `loads/{id}`: carrierId, origin, destination, pickupDate, deliverBy, miles, driverId/driverName, truckId/truckUnit, dispatcherId, status
- `loadMoney/{loadId}`: carrierId, rate, fee, feePaid (kept separate so drivers never see it)
- `documents/{id}`: carrierId, loadId, kind/category, name, tags, expiresAt, storagePath, uploadedBy, status (pending/approved/rejected/filed); truck and driver files also carry truckId + truckUnit or driverId + driverName (category "Truck files" / "Driver files"). A driver can read the filed papers of the truck they're assigned and their own driver file.
- `requests/{id}`: carrierId, truckId, text, status, reply
- `paystubs/{id}`: carrierId, driverId, period, loads[], gross, deductions, net
- `invites/{code}`: role, carrierId, used, usedBy, and for Gmail invites email, name, phone (and a dispatcher's allCarriers / assignedCarriers)

## Coming next

In-app messaging between drivers, dispatch and carriers.
