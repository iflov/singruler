output "existing_cluster_name" {
  description = "Existing GKE cluster targeted by the Spot node pool and Kubernetes manifests."
  value       = var.cluster_name
}

output "existing_cluster_location" {
  description = "Zonal location of the existing GKE cluster."
  value       = var.cluster_location
}

output "audio_bucket_name" {
  description = "Private bucket used for signed audio upload and download URLs."
  value       = google_storage_bucket.audio.name
}

output "backup_bucket_name" {
  description = "Private bucket used by the PostgreSQL backup CronJob."
  value       = google_storage_bucket.backup.name
}

output "web_bucket_name" {
  description = "Public bucket that receives apps/web/out."
  value       = google_storage_bucket.web.name
}

output "web_domain" {
  description = "Public hostname configured on the Google-managed TLS certificate."
  value       = var.web_domain
}

output "web_url" {
  description = "Public HTTPS URL for the exported web application after DNS and certificate provisioning complete."
  value       = "https://${var.web_domain}"
}

output "web_static_ip" {
  description = "Global static IPv4 address. Create an external DNS A record from web_domain to this address."
  value       = google_compute_global_address.web.address
}

output "api_static_ip" {
  description = "Global static IPv4 address reserved for the GKE API Ingress."
  value       = google_compute_global_address.api.address
}
