resource "google_container_node_pool" "spot_audio_workers" {
  name     = var.spot_node_pool_name
  cluster  = var.cluster_name
  location = var.cluster_location

  autoscaling {
    min_node_count = var.spot_min_node_count
    max_node_count = var.spot_max_node_count
  }

  node_config {
    labels = {
      workload = "audio-worker"
    }

    machine_type    = var.spot_machine_type
    service_account = "${var.node_service_account_name}@${var.project_id}.iam.gserviceaccount.com"
    spot            = true

    taint {
      key    = "workload"
      value  = "audio-worker"
      effect = "NO_SCHEDULE"
    }

    workload_metadata_config {
      mode = "GKE_METADATA"
    }
  }
}
