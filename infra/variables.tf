variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
}

variable "region" {
  description = "Google Cloud region for Cloud Run."
  type        = string
  default     = "us-central1"
}

variable "service_name" {
  description = "Cloud Run service name."
  type        = string
  default     = "hello-cloud-run"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,19}$", var.service_name))
    error_message = "service_name must be 1-20 lowercase letters, numbers, or hyphens, and start with a letter."
  }
}

variable "github_repository" {
  description = "GitHub repository allowed to deploy, in OWNER/REPOSITORY format."
  type        = string
}

variable "github_branch" {
  description = "Only this GitHub branch may authenticate to the deployer service account."
  type        = string
  default     = "infra"
}

variable "image" {
  description = "Container image to deploy. The initial value is a public hello image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "allow_unauthenticated" {
  description = "Whether to allow unauthenticated requests to the Cloud Run service."
  type        = bool
  default     = true
}
