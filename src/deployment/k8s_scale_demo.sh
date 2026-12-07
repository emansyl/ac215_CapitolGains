#!/usr/bin/env bash
# MS5 manual scaling demo: scale the frontend up, show the new pods taking traffic, then scale back down.
# Writes everything it prints to docs/ms5/evidence/scaling.log as the record the milestone asks for.
#   ./k8s_scale_demo.sh            (up to 5 replicas, back to 2)
#   UP=6 DOWN=2 ./k8s_scale_demo.sh
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
UP=${UP:-5}; DOWN=${DOWN:-2}
NS=(-n "$K8S_NAMESPACE")
LOG=../../docs/ms5/evidence/scaling.log
mkdir -p "$(dirname "$LOG")"
exec > >(tee "$LOG") 2>&1

run() { echo; echo "\$ $*"; "$@"; }
ip=$(kubectl "${NS[@]}" get service frontend-app -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
REQUESTS=${REQUESTS:-40}
hits() { # $REQUESTS requests through the load balancer; count which pod answered each (from the X-Served-By header)
  for _ in $(seq 1 "$REQUESTS"); do curl -s -o /dev/null -D - "http://$ip/health" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-served-by"{print $2}'; done | sort | uniq -c
}

echo "# Manual scaling demo, $(date -u +%Y-%m-%dT%H:%M:%SZ), cluster $GKE_CLUSTER ($GKE_ZONE)"
run kubectl "${NS[@]}" get deployment frontend-app
run kubectl "${NS[@]}" get pods -l app=frontend-app -o wide
echo; echo "Requests per pod before scaling:"; hits

run kubectl "${NS[@]}" scale deployment/frontend-app --replicas "$UP"
run kubectl "${NS[@]}" rollout status deployment/frontend-app --timeout 5m
sleep 20  # a Ready pod takes a few seconds to join each node's forwarding rules behind the load balancer
run kubectl "${NS[@]}" get pods -l app=frontend-app -o wide
echo; echo "Requests per pod with $UP replicas:"; hits

run kubectl "${NS[@]}" scale deployment/frontend-app --replicas "$DOWN"
sleep 20  # terminating pods leave the Service endpoints, then exit
run kubectl "${NS[@]}" get pods -l app=frontend-app -o wide
echo; echo "Requests per pod after scaling back to $DOWN:"; hits
run kubectl "${NS[@]}" get events --field-selector involvedObject.kind=ReplicaSet --sort-by=.lastTimestamp
