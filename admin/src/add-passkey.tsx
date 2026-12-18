// "Add a passkey on this device", in the user menu: a passkey lives on one phone or computer, so each device you
// sign in from gets its own.
import { useNotify } from "ra-core";
import { KeyRound } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getToken, setToken } from "@/lib/auth-provider";
import { passkeyRegister } from "@/lib/passkey";

export const AddPasskeyMenuItem = () => {
  const notify = useNotify();
  const add = async () => {
    const token = getToken();
    if (!token) return;
    try {
      setToken(await passkeyRegister({ bearer: token }));
      notify("Passkey added on this device");
    } catch (e) {
      notify(e instanceof Error ? e.message : "The passkey could not be created", { type: "error" });
    }
  };
  return (
    <DropdownMenuItem onClick={add} className="cursor-pointer">
      <KeyRound />
      Add a passkey on this device
    </DropdownMenuItem>
  );
};
