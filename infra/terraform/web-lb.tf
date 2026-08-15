resource "google_compute_global_address" "web" {
  name = "singruler-web-ip"
}

resource "google_compute_global_address" "api" {
  name = "singruler-api-ip"
}

resource "google_compute_backend_bucket" "web" {
  name        = "singruler-web-backend"
  bucket_name = google_storage_bucket.web.name
  enable_cdn  = true
}

resource "google_compute_url_map" "web" {
  name            = "singruler-web-url-map"
  default_service = google_compute_backend_bucket.web.id
}

resource "google_compute_managed_ssl_certificate" "web" {
  name = "singruler-web-certificate"

  managed {
    domains = [var.web_domain]
  }
}

resource "google_compute_target_https_proxy" "web" {
  name             = "singruler-web-https-proxy"
  url_map          = google_compute_url_map.web.id
  ssl_certificates = [google_compute_managed_ssl_certificate.web.id]
}

resource "google_compute_global_forwarding_rule" "web_https" {
  name                  = "singruler-web-https"
  ip_address            = google_compute_global_address.web.id
  ip_protocol           = "TCP"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  port_range            = "443"
  target                = google_compute_target_https_proxy.web.id
}
