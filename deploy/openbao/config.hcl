# Single-node OpenBao for ScroSync hosted/self-host compose stacks.
# Data and init keys are persisted in separate volumes; back up both.
storage "raft" {
  path    = "/openbao/file"
  node_id = "scrosync-1"
}

listener "tcp" {
  address         = "0.0.0.0:8200"
  cluster_address = "0.0.0.0:8201"
  tls_disable     = 1
}

api_addr     = "http://openbao:8200"
cluster_addr = "http://openbao:8201"
ui = false
default_lease_ttl = "87600h"
max_lease_ttl     = "87600h"
