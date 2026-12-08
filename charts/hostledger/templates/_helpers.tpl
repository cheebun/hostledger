{{- define "hostledger.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "hostledger.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "hostledger.selectorLabels" -}}
app.kubernetes.io/name: {{ include "hostledger.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "hostledger.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "hostledger.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/* "repo@digest" when digest is set, else "repo:tag". Args: dict "image" <image values> "tag" <tag fallback>. */}}
{{- define "hostledger.imageRef" -}}
{{- if .image.digest }}
{{- printf "%s@%s" .image.repository .image.digest }}
{{- else }}
{{- printf "%s:%s" .image.repository (.image.tag | default .tag) }}
{{- end }}
{{- end }}

{{- define "hostledger.coreImage" -}}
{{- include "hostledger.imageRef" (dict "image" .Values.core.image "tag" .Chart.AppVersion) }}
{{- end }}

{{/* The dashboard has its own version: no appVersion fallback. */}}
{{- define "hostledger.dashboardImage" -}}
{{- $img := .Values.dashboard.image }}
{{- if not (or $img.tag $img.digest) }}
{{- fail "dashboard.enabled is true but no dashboard image is pinned: set dashboard.image.tag or dashboard.image.digest, or dashboard.enabled=false" }}
{{- end }}
{{- include "hostledger.imageRef" (dict "image" $img "tag" "") }}
{{- end }}

{{/* True (non-empty) in SQLite mode, i.e. no PostgreSQL Secret configured. */}}
{{- define "hostledger.sqlite" -}}
{{- if not .Values.database.existingSecret }}true{{ end }}
{{- end }}

{{/* Name of the PVC holding /data. */}}
{{- define "hostledger.claimName" -}}
{{- .Values.persistence.existingClaim | default (include "hostledger.fullname" .) }}
{{- end }}

{{/* Container securityContext shared by core and the dashboard init container. */}}
{{- define "hostledger.containerSecurityContext" -}}
runAsNonRoot: true
runAsUser: 65532
runAsGroup: 65532
readOnlyRootFilesystem: true
allowPrivilegeEscalation: false
capabilities:
  drop: [ALL]
seccompProfile:
  type: RuntimeDefault
{{- end }}
