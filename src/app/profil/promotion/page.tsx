import AlumniPage from "@/components/navigation/AlumniPage";
import ProfileEditor from "@/features/profile/ProfileEditor";

export default function PromotionPage() {
  return (
    <AlumniPage section="profile" title="De quelle promotion êtes-vous ?" narrow>
      <ProfileEditor firstVisit />
    </AlumniPage>
  );
}
