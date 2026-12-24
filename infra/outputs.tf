output "cloud_run_url" {
  description = "URL of the deployed Cloud Run service."
  value       = google_cloud_run_v2_service.service.uri
}

output "wif_provider" {
  description = "Set this as the GCP_WIF_PROVIDER GitHub Actions repository variable."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "deployer_service_account_email" {
  description = "Set this as the GCP_DEPLOYER_SERVICE_ACCOUNT GitHub Actions repository variable."
  value       = google_service_account.github_deployer.email
}

