import AlumniPage from "@/components/navigation/AlumniPage";
import ActivityEditor from "@/features/activities/ActivityEditor";

export default function ContributionPage() {
  return (
    <AlumniPage section="profile" title="Mon activité professionnelle">
      <ActivityEditor />
    </AlumniPage>
  );
}
