import { cookies } from "next/headers";

import CockpitLoader from "@/features/cockpit/CockpitLoader";
import PublicHome from "@/features/home/PublicHome";

export default async function Home() {
  const cookieStore = await cookies();
  return cookieStore.has("__Host-alumni_session") ? <CockpitLoader /> : <PublicHome />;
}
