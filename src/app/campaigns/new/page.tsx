import { CampaignFiles } from "@/components/campaign-files";
import { Crumb } from "@/components/common";

export default function NewCampaign() {
  return (
    <>
      <Crumb current="Create" />
      <div className="heading">
        <div>
          <h1>Create campaign</h1>
          <p className="muted mt-2">Add your lead list and the profile you want to qualify it against.</p>
          <p className="muted mt-1">After upload, you can review the generated qualification prompts before processing starts.</p>
        </div>
      </div>
      <div className="max-w-2xl">
        <CampaignFiles />
      </div>
    </>
  );
}
