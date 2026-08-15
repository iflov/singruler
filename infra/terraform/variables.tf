variable "project_id" {
  description = "GCP project id that owns the SingRuler runtime resources."
  type        = string
}

variable "region" {
  description = "Primary GCP region."
  type        = string
  default     = "asia-northeast3"
}

variable "cluster_name" {
  description = "Existing GKE cluster name. Week4 only adds the Spot worker node pool."
  type        = string
  default     = "singruler-gke"
}

variable "cluster_location" {
  description = "Location of the existing zonal GKE cluster. Keep this zonal so the GKE free-tier management credit can apply."
  type        = string
  default     = "asia-northeast3-a"
}

variable "node_service_account_name" {
  description = "IAM service account name used by GKE nodes to pull images and publish logs and metrics."
  type        = string
  default     = "singruler-gke-nodes"
}

variable "audio_bucket_name" {
  description = "Existing private audio upload bucket. Import before apply when already created by the infra base slice."
  type        = string
}

variable "web_bucket_name" {
  description = "Public GCS bucket that hosts the exported Next.js application."
  type        = string
}

variable "web_domain" {
  description = "Public web hostname without a scheme. Point its DNS A record to the web_static_ip output."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$", var.web_domain))
    error_message = "web_domain must be a lowercase hostname without a scheme or path."
  }
}

variable "backup_bucket_name" {
  description = "Private pg_dump backup bucket."
  type        = string
}

variable "spot_node_pool_name" {
  description = "GKE Spot node pool dedicated to audio workers."
  type        = string
  default     = "spot-audio-workers"
}

variable "spot_machine_type" {
  description = "Machine type for the Spot audio worker pool."
  type        = string
  default     = "e2-medium"
}

variable "spot_min_node_count" {
  description = "Minimum Spot worker nodes."
  type        = number
  default     = 0
}

variable "spot_max_node_count" {
  description = "Maximum Spot worker nodes."
  type        = number
  default     = 2
}
