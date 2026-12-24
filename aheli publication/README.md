# Aaheli Publishers

A responsive Bengali-publisher storefront with a searchable catalogue, category filters, a saved shopping cart, database-backed book requests and orders, and Razorpay payment verification.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the application component and request-flow diagram.

## Run locally

Requires Node.js 18 or newer and a running PostgreSQL server.

```powershell
npm install
Copy-Item .env.example .env
# Set DATABASE_URL and the other local settings in .env
npm start
```

Create a database and application user on PostgreSQL first:

```sql
CREATE USER aaheli_app WITH PASSWORD 'replace-with-a-private-password';
CREATE DATABASE aaheli_publishers OWNER aaheli_app;
```

Set `DATABASE_URL` in `.env`, for example `postgresql://aaheli_app:your-password@localhost:5432/aaheli_publishers`. The app creates its tables and seeds the sample catalogue the first time it connects. Open <http://localhost:3000>. The catalogue and cart work without payment credentials. Checkout will report that payments are not configured until Razorpay test credentials are added.

## Deploy to Google Cloud Run

The GitHub Actions workflow in `../.github/workflows/deploy-cloud-run.yml` runs tests on the `self-hosted-gcp` runner for pull requests and pushes to `sridev1`, then deploys after a successful push to that branch (or when run manually). The runner needs Node.js and the Google Cloud CLI with access to GitHub Actions OIDC. Images are built remotely with Google Cloud Build, so Docker does not need to run on the GitHub Actions runner.

The workflow is configured for the `hello-cloud-run` service in project `project-28aa768c-1384-4854-bfe`, region `us-central1`. It pushes images to the `cloud-run-source-deploy` Artifact Registry repository and stages source in `gs://project-28aa768c-1384-4854-bfe_cloudbuild/source`.

Configure these optional GitHub repository **Actions variables**:

| Variable | Example / purpose |
| --- | --- |
| `CLOUD_RUN_RUNTIME_SERVICE_ACCOUNT` | (Recommended) Service account used by the running Cloud Run service |
| `CLOUD_RUN_SECRET_BINDINGS` | Comma-separated environment-to-Secret-Manager bindings; see below |

One-time GCP setup must be done by a project administrator. Enable the Cloud Run, Cloud Build, Artifact Registry, IAM Credentials, and Secret Manager APIs, create the Artifact Registry repository, and grant the required identities access. The workflow deployer needs `roles/iam.workloadIdentityUser` binding from GitHub, `roles/cloudbuild.builds.editor`, `roles/serviceusage.serviceUsageConsumer`, and `roles/run.admin` on the project, `roles/iam.serviceAccountUser` on the runtime service account, and bucket-scoped `roles/storage.objectAdmin` on the source bucket. The Cloud Build execution service account needs bucket-scoped `roles/storage.objectViewer` on the source bucket and repository-scoped `roles/artifactregistry.writer`. The runtime service account needs `roles/secretmanager.secretAccessor` on each secret used by the service.

Run these commands as a project administrator. The latest build log confirms the default staging bucket exists. If the Artifact Registry repository already exists, skip its create command:

```powershell
$projectId = "project-28aa768c-1384-4854-bfe"
$deployer = "hello-cloud-run-deployer@$projectId.iam.gserviceaccount.com"
$bucket = "gs://${projectId}_cloudbuild"
$buildServiceAccount = "509404167458-compute@developer.gserviceaccount.com"
$region = "us-central1"

gcloud services enable cloudbuild.googleapis.com artifactregistry.googleapis.com run.googleapis.com iamcredentials.googleapis.com secretmanager.googleapis.com --project=$projectId
gcloud artifacts repositories create cloud-run-source-deploy --repository-format=docker --location=$region --project=$projectId
gcloud projects add-iam-policy-binding $projectId `
  --member="serviceAccount:$deployer" `
  --role="roles/serviceusage.serviceUsageConsumer"

gcloud storage buckets add-iam-policy-binding $bucket `
  --member="serviceAccount:$deployer" `
  --role="roles/storage.objectAdmin"

gcloud artifacts repositories add-iam-policy-binding cloud-run-source-deploy --location=$region --project=$projectId --member="serviceAccount:$buildServiceAccount" --role="roles/artifactregistry.writer"
gcloud storage buckets add-iam-policy-binding $bucket --member="serviceAccount:$buildServiceAccount" --role="roles/storage.objectViewer"
gcloud projects add-iam-policy-binding $projectId --member="serviceAccount:$buildServiceAccount" --role="roles/logging.logWriter"
```

The Cloud Build execution account shown in the latest build error is `509404167458-compute@developer.gserviceaccount.com`. If `gcloud builds get-default-service-account --project=$projectId` reports a different account, use that account in the two Cloud Build IAM bindings above. Create the staging bucket only if it is absent. Grant the GitHub identity `roles/iam.workloadIdentityUser` on the deploy service account and grant the runtime service account `roles/secretmanager.secretAccessor` on each secret used by the service.

The workflow submits builds asynchronously and polls their status, so it does not need project-wide log-read access. To view Cloud Build logs interactively, grant the appropriate log-viewing role to the human operator who needs access.

Create Secret Manager secrets for the database URL and admin credentials, then set `CLOUD_RUN_SECRET_BINDINGS` to, for example:

```text
DATABASE_URL=database-url:latest,ADMIN_USERNAME=admin-username:latest,ADMIN_PASSWORD=admin-password:latest
```

Add bindings for `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `FACEBOOK_APP_ID`, and `FACEBOOK_APP_SECRET` as needed. The service needs a reachable PostgreSQL database; its `DATABASE_URL` secret should contain the production connection string. Cloud Run's filesystem is ephemeral, so admin-uploaded author portraits will not persist across instance replacements. Store persistent uploads in external object storage before relying on them in production.

## Database

PostgreSQL stores the catalogue, author profiles, submitted book requests and contact messages, checkout orders, customer accounts and sessions, signed-in customer book likes, and daily aggregated public page-view counts. Contact messages can be reviewed in the authenticated admin dashboard; book likes are shown on the catalogue and retained in PostgreSQL. Page-view analytics stores only the page path, date, and count; it does not use cookies or retain visitor identifiers. Orders include an item/price snapshot and delivery details; payment status changes from `pending` to `paid` after verification, while fulfilment progress is tracked separately. Configure the connection with `DATABASE_URL` in `.env`. The PostgreSQL database must already exist, and the application user needs permission to create and modify tables.

The catalogue is seeded from `server.js` on startup and synchronized into PostgreSQL. To change it later, use a PostgreSQL database tool. Keep backups private: orders contain customer contact and delivery details, and contact messages contain sender information.

Switching from MySQL does not copy existing records. Export and migrate any MySQL data separately before using PostgreSQL for production.

## Admin dashboard

The server loads settings from `.env` automatically. A local `.env` file is provided for development and is excluded from Git. Open it to see the generated admin username and password. To set up another copy of the project, copy `.env.example` to `.env` and replace the placeholder with a private random password of at least 16 characters:

```powershell
Copy-Item .env.example .env
# Edit .env and set a private password
npm start
```

Visit <http://localhost:3000/admin> (or <http://localhost:3000/admin/authors>) and sign in using the username and password from `.env`. The Admin interface is dedicated to author profiles: add one author per profile, write an optional description of up to 1,000 characters, and optionally upload a JPEG, PNG, or WebP portrait up to 5 MB. The description appears on the author's storefront detail page.

Admin access is disabled until both variables are configured. Successful sign-in uses an HTTP-only, same-site session cookie that expires after eight hours. Use HTTPS before exposing the site publicly, and never commit real credentials. Restart the server after changing `.env`.

## Configure Razorpay

Create a Razorpay account and use **test keys** while developing. Set these environment variables in the server's environment; do not put the secret in browser code or commit it:

- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`

Example PowerShell session:

```powershell
$env:RAZORPAY_KEY_ID = "rzp_test_your_key_id"
$env:RAZORPAY_KEY_SECRET = "your_test_key_secret"
npm start
```

The server calculates the order total from the database catalogue, creates a Razorpay order, stores it locally as pending, and verifies the returned signature using the secret on the server before marking it paid. For production, also configure Razorpay webhooks and reconcile payment status, backups, shipping, tax, and applicable policies before accepting live orders.

## Update the catalogue

The catalogue snapshot in `data/aaheli-books.json` contains 222 Aaheli Publishers books. Cover images are linked from the official site, and catalogue records are synchronized into PostgreSQL at startup. Desh Publication books are excluded from the storefront and removed from the catalogue table; previously saved order snapshots are retained. Confirm prices and availability before publishing; prices are always calculated on the server for checkout.

The Authors section is generated from the current catalogue author credits. Comma- and ampersand-separated co-authors are listed individually, and a shared book appears for each credited author. Selecting an author opens only books credited to that author. Each catalogue author has a generic silhouette JPG named from the author's lowercase, hyphenated name (for example, `images/authors/asim-kr-mahanti.jpg` and `images/authors/debabrata-sarkar.jpg`); these may be replaced with author photos. Alternatively, upload portraits and add author profiles at `/admin/authors`; saved portraits override the matching name-based image, and profiles for authors not yet present in the catalogue can also be added.

Book requests and messages submitted at <http://localhost:3000/contact> are saved to PostgreSQL rather than requiring the visitor's email app. Signed-in customers can like or unlike each catalogue book once; the current like count is visible to all readers. Customers can open **Track order** on the storefront and look up an order using its order ID and checkout phone number. The checkout redirects to this page with the order ID filled in after payment verification. Courier tracking links and shipment notifications are not included.

## Test

```powershell
npm test
```

PostgreSQL integration tests are skipped unless `POSTGRES_TEST_URL` is set. Use a dedicated test database URL; the tests may create and modify tables and records in it.
