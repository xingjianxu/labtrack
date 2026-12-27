import { useState } from "react";
import { Alert, Button, Text } from "@bixlab/mtone";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { navigate } from "../../lib/navigation";

export function SwitchBanner() {
  const { session, invalidSwitch, restore } = useSession();
  const [error, setError] = useState("");
  if (
    !invalidSwitch &&
    (!session || session.real.accountId === session.effective.accountId)
  )
    return null;
  async function exit() {
    try {
      await restore();
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出切换失败");
    }
  }
  return (
    <div className="lt-row lt-switch-banner" role="status">
      <Text strong>
        {invalidSwitch ? (
          "当前代办身份已失效"
        ) : (
          <>
            <StudentProfileCard
              personId={session!.real.personId}
              name={session!.real.name}
            />
            {" 正在代办 "}
            <StudentProfileCard
              personId={session!.effective.personId}
              name={session!.effective.name}
            />
          </>
        )}
      </Text>
      <Button onClick={() => void exit()}>退出切换</Button>
      {error && <Alert tone="error" title={error} />}
    </div>
  );
}

