resource "google_container_node_pool" "spot_audio_workers" {
  name     = var.spot_node_pool_name
  cluster  = var.cluster_name
  location = var.region

  autoscaling {
    min_node_count = var.spot_min_node_count
    max_node_count = var.spot_max_node_count
  }

  node_config {
    labels = {
      workload = "audio-worker"
    }

    machine_type = var.spot_machine_type
    spot         = true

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
