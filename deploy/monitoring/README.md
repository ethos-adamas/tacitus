# Monitoring Tacitus su K3s (`tacitus-monitoring`)

Stack di osservabilità leggero per K3s single-node composto da:

- **VictoriaMetrics** (`victoriametrics/victoria-metrics:v1.116.0`): storico metriche con retention `90d` su PVC `local-path` (`5Gi`), scraping ogni `15s` di:
  1. `tacitus-backend.tacitus.svc.cluster.local:9090/metrics` (metriche aggregate anonime del relay)
  2. `node-exporter` (`DaemonSet` su `:9100`)
  3. Kubelet cAdvisor K3s (via proxy API Kubernetes `/api/v1/nodes/<node>/proxy/metrics/cadvisor` con RBAC read-only minimale)
  4. `kube-state-metrics.tacitus-monitoring.svc.cluster.local:8080/metrics`
- **node-exporter** (`prom/node-exporter:v1.9.1`): metriche CPU, RAM, load average, file descriptor, disco e rete del nodo host.
- **kube-state-metrics** (`registry.k8s.io/kube-state-metrics/kube-state-metrics:v2.15.0`): limiti CPU/RAM dei container e conteggio restart pod.
- **Grafana** (`grafana/grafana:11.6.0`) + sidecar **Tailscale** (`tailscale/tailscale:v1.104.7`):
  - Nessun `Ingress` pubblico su Internet.
  - Accesso esclusivamente sulla tua tailnet privata via HTTPS automatico (`https://tacitus-metrics.<tua-tailnet>.ts.net`), protetto dalle chiavi crittografiche di Tailscale (`GF_AUTH_ANONYMOUS_ENABLED=true`, `GF_AUTH_ANONYMOUS_ORG_ROLE=Admin`, nessun form di login).
  - Due dashboard già provisionate al boot:
    - **`Tacitus — Piattaforma & Utenti`** (dashboard predefinita)
    - **`Tacitus — Infrastruttura & Stress`**

---

## 1. Prerequisiti su Tailscale Admin Console

1. Accedi alla [Tailscale Admin Console](https://login.tailscale.com/admin/dns) → **DNS**:
   - Abilita **MagicDNS**.
   - Abilita **HTTPS Certificates** (necessario affinché `TS_SERVE_CONFIG` generi il certificato TLS privato per `tacitus-metrics.<tua-tailnet>.ts.net`).
2. Vai su **Settings** → **Keys** → **Generate auth key**:
   - Genera una **Auth key** (`tskey-auth-...`).
   - Impostazione consigliata: **Reusable** (oppure **Single-use**, dato che lo stato del nodo viene salvato sul PVC `tailscale-state` da `128Mi`, ma una key reusable o taggata evita rigenerazioni manuali se il PVC viene ricreato).
   - Se usi ACL basate su tag, assegna il tag appropriato alla key oppure verifica che i tuoi dispositivi client nella tailnet possano raggiungere il nodo `tacitus-metrics` sulla porta `443`.

---

## 2. Creazione del Namespace e del Secret `tailscale-auth`

Prima di applicare i manifest Kustomize (oppure creando prima il namespace), inserisci la tua Auth Key nel Secret Kubernetes `tailscale-auth` nel namespace `tacitus-monitoring` (non committare mai questo valore in Git):

```bash
kubectl apply -f deploy/monitoring/namespace.yaml

kubectl -n tacitus-monitoring create secret generic tailscale-auth \
  --from-literal=TS_AUTHKEY='tskey-auth-SOSTITUISCI_CON_LA_TUA_KEY'
```

Se devi ruotare la key in futuro:

```bash
kubectl -n tacitus-monitoring create secret generic tailscale-auth \
  --from-literal=TS_AUTHKEY='tskey-auth-NUOVA_KEY' \
  --dry-run=client -o yaml | kubectl apply -f -
```

---

## 3. Deploy dello stack con Kustomize

Applica l'intero overlay `deploy/monitoring/` separatamente rispetto a `deploy/`:

```bash
kubectl apply -k deploy/monitoring/
```

Verifica che tutti i pod diventino `Running` / `Ready`:

```bash
kubectl -n tacitus-monitoring get pods,pvc,svc
```

Controlla nei log del sidecar Tailscale che il nodo si sia registrato nella tailnet:

```bash
kubectl -n tacitus-monitoring logs deploy/grafana -c tailscale
```

---

## 4. Accesso a Grafana

### Metodo principale: Tailscale HTTPS privato

Dal tuo laptop o telefono connesso alla stessa tailnet apri:

```text
https://tacitus-metrics.<tua-tailnet>.ts.net
```

*(Puoi vedere il dominio exact `<tua-tailnet>.ts.net` nella Tailscale Admin Console sotto Machines → `tacitus-metrics`.)*

### Fallback di emergenza: `kubectl port-forward`

Il Service `grafana` è di tipo `ClusterIP` e ascolta internamente su `:3000`. Se necessario puoi raggiungerlo anche via tunnel `kubectl` senza sidecar:

```bash
kubectl -n tacitus-monitoring port-forward svc/grafana 3000:3000
```

Poi apri `http://127.0.0.1:3000`.

---

## 5. Verifica di sicurezza (zero esposizione pubblica)

Conferma che non esista alcun `Ingress`, `LoadBalancer` o `NodePort` nel namespace `tacitus-monitoring`, e che l'`Ingress` pubblico in `tacitus` non esponga né `/metrics` né Grafana:

```bash
kubectl -n tacitus-monitoring get ingress,svc
kubectl -n tacitus get ingress -o yaml
```

Output atteso:
- In `tacitus-monitoring`: zero risorse `Ingress`, tutti i `Service` sono `ClusterIP` (o headless `None` per `node-exporter`).
- In `tacitus`, `Ingress/tacitus` instrada `/ws` e `/api` al backend e `/` al frontend. Entrambi i servizi usano la porta `http`. La porta `9090` del backend per le metriche rimane interna.
- **Firewall host per `node-exporter`**: `node-exporter` usa `hostNetwork: true` sulla porta TCP `9100` per leggere le interfacce di rete dell'host. Assicurati che il firewall del nodo K3s (es. `ufw` / `nftables` / firewall cloud) blocchi il traffico esterno in ingresso su TCP `9100`, lasciandola raggiungibile solo dalla rete interna del cluster.
