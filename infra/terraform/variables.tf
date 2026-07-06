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

variable "audio_bucket_name" {
  description = "Existing private audio upload bucket. Import before apply when already created by the infra base slice."
  type        = string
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
