# Cloud Run on Google Cloud with Terraform and GitHub Actions

This repository provisions Cloud Run and its supporting Google Cloud
infrastructure with Terraform. GitHub Actions uses Workload Identity Federation
(OIDC) to apply infrastructure changes. The Terraform state file is committed
to the `infra` branch as requested; no Docker build or long-lived Google
service-account key is needed.

Cloud Run requires a container image to start a service. This example points at
Google's public hello image as a placeholder; it does not build or deploy your
application.

> **State file warning:** Terraform state is plain text and can contain
> sensitive values. Anyone who can read this repository can read the state.
> GitHub is not a Terraform state backend: it does not provide state locking,
> and old state versions remain in Git history. Use a private repository, never
> store secrets in Terraform-managed resources, and avoid running local applies
> while GitHub Actions is running. A remote backend such as GCS is safer.

## What you need

- A Google Cloud project with billing enabled.
- Permission in that project to enable APIs, create service accounts and
  Workload Identity Federation resources, assign IAM roles, and deploy Cloud
  Run. An organization administrator may need to allow Workload Identity
  Federation.
- The Google Cloud CLI (`gcloud`), Terraform 1.5 or later, and Git.
- A GitHub repository containing this code on the `infra` branch. The workflow
  applies infrastructure on pushes to `infra`.
- A registered, online **Linux** self-hosted GitHub Actions runner with both
  labels `self-hosted` and `self-hosted-gcp`. The workflow targets that runner.

The commands below use project `project-28aa768c-1384-4854-bfe` and repository
`expediteinternationa/ahelipublicsers`. The project ID is not a secret; never
put a service-account key or application secrets in the repository.

## 1. Sign in to Google Cloud

Sign in to Google Cloud as your user. This is the one-time setup login; GitHub
Actions will use OIDC instead.

```powershell
gcloud auth login
gcloud config set project project-28aa768c-1384-4854-bfe
gcloud auth application-default login
gcloud auth application-default set-quota-project project-28aa768c-1384-4854-bfe
```

## 2. Create the Google Cloud resources

Initialize Terraform and apply it. Use the exact GitHub owner/repository name;
the allowed deployment branch is `infra`.

```powershell
terraform -chdir=infra init

terraform -chdir=infra apply `
  -var="project_id=project-28aa768c-1384-4854-bfe" `
  -var="github_repository=expediteinternationa/ahelipublicsers"
```

Terraform creates the Cloud Run service and runtime identity, GitHub OIDC
identity pool/provider, and a dedicated GitHub Actions deployer service
account. Cloud Run starts with Google's public hello container image.

At the end of the apply, copy the `wif_provider` and
`deployer_service_account_email` output values. You can print them again with:

```powershell
terraform -chdir=infra output
```

The state file is at `infra/terraform.tfstate`. Commit it to the `infra` branch
so GitHub Actions can continue from the same state:

```powershell
git add infra/terraform.tfstate
git commit -m "Add Terraform state"
git push origin infra
```

If this configuration was previously initialized with the GCS backend, run
`terraform -chdir=infra init -migrate-state` instead of plain `init` to move its
state into the repository's local state file.

## 3. Configure GitHub Actions variables

In your GitHub repository, open **Settings → Secrets and variables → Actions →
Variables** and add these repository variables:

| Variable | Value |
| --- | --- |
| `GCP_REGION` | `us-central1`, or the region you selected |
| `GCP_WIF_PROVIDER` | The Terraform `wif_provider` output |
| `GCP_DEPLOYER_SERVICE_ACCOUNT` | The Terraform `deployer_service_account_email` output |

You do **not** need to add a GitHub secret containing a Google credential. The
workflow requests a short-lived identity token from GitHub and exchanges it
with Google Cloud. The Terraform provider only trusts this repository and the
`infra` branch.

## 4. Apply infrastructure from CI/CD

Push changes to the `infra` branch. In **Actions → Apply Cloud Run
infrastructure**, you can also start the workflow manually (select the `infra`
branch).

The workflow authenticates to Google Cloud using GitHub OIDC, runs
`terraform apply`, and commits an updated `infra/terraform.tfstate` back to the
branch. Concurrent workflow applies are serialized. The workflow does not build
or push an application image.

The workflow needs permission to push to `infra`. If branch protection rules
prevent GitHub Actions from pushing commits, the state update step will fail.

The Cloud Run URL is available in the workflow log, or locally with:

```powershell
terraform -chdir=infra output cloud_run_url
```

## Customize

- Set `GCP_REGION` in GitHub and pass the same region in the initial Terraform
  apply if you do not want `us-central1`.
- If you deploy to a different Google Cloud project, update `TF_VAR_project_id`
  in `.github/workflows/deploy.yml` and use that project ID in the local setup
  commands.
- Set Terraform variable `service_name` when applying if you want a different
  Cloud Run service name.
- To use your own prebuilt image, set Terraform variable `image` to its full
  image URL and ensure the Cloud Run runtime identity can read it.
- The example is public by default. To require authentication, apply with
  `-var="allow_unauthenticated=false"`; the sample then won't grant public
  invocation.
- The WIF provider only accepts the branch in Terraform variable
  `github_branch`. If you change the deploy branch, update that value and the
  workflow trigger.

## Tear down

To remove the Cloud Run and related resources, run `terraform -chdir=infra
destroy` with the same variables used during apply. Commit and push the updated
state file after the destroy completes.
