
export const MOBILE_APP_ID = "com.startlineau.app";

export const APPLE_TEAM_ID = "";

export const ANDROID_CERT_SHA256: string[] = [];

export const APP_LINK_PATHS = ["/events/*", "/activity", "/activity/*", "/checkin/*", "/organiser", "/organiser/*"];

export function appleAppSiteAssociation(teamId: string = APPLE_TEAM_ID) {
  if (!teamId) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${teamId}.${MOBILE_APP_ID}`],
          components: APP_LINK_PATHS.map((path) => ({ "/": path })),
        },
      ],
    },
  };
}

export function androidAssetLinks(fingerprints: string[] = ANDROID_CERT_SHA256) {
  if (fingerprints.length === 0) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: MOBILE_APP_ID,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}
