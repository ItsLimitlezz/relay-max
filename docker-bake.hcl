# Relay Pro Max's build (docker buildx bake): two targets, one image.
#   ctd-obs  CTD OBS, built by ctd-obs's own Dockerfile (ctd-obs/server/Dockerfile, target ctd-obs): a FROM scratch
#            stage holding /out/opt/ctd-obs (self-contained) and /out/usr/share/doc/ctd-obs. CTD OBS is built there
#            only; this repository doesn't build it a second time.
#   image    the root Dockerfile, with that stage passed in as its named context "ctd-obs".
#
#   git submodule update --init --recursive
#   docker buildx bake --load                 # relay-pro-max:local
#   TAG=relay-pro-max:ci docker buildx bake --load
# CI (.github/workflows/image.yml) adds the cache settings and the revisions below.

variable "TAG" { default = "relay-pro-max:local" }
variable "CTD_BUILD_COMMIT" { default = "" }
variable "CTD_BUILD_DATE" { default = "" }
# CTD OBS's version string and licence notices (its build context has no .git)
variable "CTD_OBS_COMMIT" { default = "" }
variable "CTD_OBS_REVISION" { default = "unknown" }
variable "CTD_OBS_PLUGIN_REVISION" { default = "unknown" }
variable "CTD_OBS_CANVAS_REVISION" { default = "unknown" }

group "default" {
  targets = ["image"]
}

target "ctd-obs" {
  context    = "ctd-obs"
  dockerfile = "server/Dockerfile"
  target     = "ctd-obs"
  platforms  = ["linux/amd64"]
  args = {
    CTD_OBS_COMMIT          = CTD_OBS_COMMIT
    CTD_OBS_REVISION        = CTD_OBS_REVISION
    CTD_OBS_PLUGIN_REVISION = CTD_OBS_PLUGIN_REVISION
    CTD_OBS_CANVAS_REVISION = CTD_OBS_CANVAS_REVISION
  }
}

target "image" {
  context    = "."
  dockerfile = "Dockerfile"
  contexts = {
    ctd-obs = "target:ctd-obs"
  }
  platforms = ["linux/amd64"]
  args = {
    CTD_BUILD_COMMIT = CTD_BUILD_COMMIT
    CTD_BUILD_DATE   = CTD_BUILD_DATE
  }
  labels = {
    "org.opencontainers.image.title"    = "Relay Pro Max"
    "org.opencontainers.image.licenses" = "AGPL-3.0-only AND GPL-2.0-or-later"
  }
  tags = [TAG]
}
