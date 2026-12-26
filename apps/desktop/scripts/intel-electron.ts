import { downloadArtifact } from "@electron/get";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const angleRelease = "angle-metal-159.0.8154.112-1";
const libraries = "Frameworks/Electron Framework.framework/Versions/A/Libraries";
const checksums = {
  "libEGL.dylib": "46ee77f45fd6a96b5ef1b96d274f804dfe2a87a0f0fc7ce1f732140a2d2c8907",
  "libGLESv2.dylib": "14d226fbdb2fcd803baf9f39a240ea1014b4d4d8bbe667cb27af64e1b0457677",
  "ANGLE-LICENSE.txt": "bf4da21bd20bcfb5b60b7ecc67fa864a79be049e21d6178076887f178dd6c71a",
};

export const angleFiles = Object.keys(checksums).map((name) => ({
  name,
  to: `${name.endsWith(".dylib") ? libraries : "Resources"}/${name}`,
}));

class IntelAngleError extends Schema.TaggedError<IntelAngleError>()("IntelAngleError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const verifyIntelElectron = Effect.fn("IntelAngle.verify")(function* (version: string) {
  if (version !== "44.13.3") {
    return yield* new IntelAngleError({ message: `Unverified ANGLE for Electron ${version}` });
  }
});

export const downloadIntelAngle = Effect.fn("IntelAngle.download")(function* (version: string) {
  yield* verifyIntelElectron(version);
  return yield* Effect.forEach(
    angleFiles,
    ({ name, to }) =>
      Effect.tryPromise({
        try: () =>
          downloadArtifact({
            version,
            artifactName: name,
            isGeneric: true,
            mirrorOptions: {
              mirror:
                "https://github.com/Saikrishna1876/electron-intel-metal-build/releases/download/",
              customDir: angleRelease,
            },
            checksums,
          }),
        catch: (cause) =>
          new IntelAngleError({ message: `Could not download or verify ${name}`, cause }),
      }).pipe(Effect.map((from) => ({ from, to }))),
    { concurrency: 3 },
  );
});
