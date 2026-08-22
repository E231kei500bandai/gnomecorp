import { requireArea } from "@/lib/auth";
import { getStaffDirectory } from "@/lib/staff-directory";
import { Section, Pill } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { RoleAssignForm, RemoveRoleButton } from "@/components/admin/access-forms";

export const dynamic = "force-dynamic";

export default async function AdminAccessPage() {
  await requireArea("adminMgmt"); // SUPER_ADMIN only
  const staff = await getStaffDirectory();

  return (
    <>
      <Section title="Grant a role">
        <p className="adm-faint text-xs mb-2">
          Assign a role to any player. Read-only roles (network staff, government official, legal) can view but never
          change anything; moderators only handle reports; admins have full operational access. The owner
          (super-admin) is rooted in server config and can&apos;t be granted or changed here.
        </p>
        <RoleAssignForm />
      </Section>

      <Section title="Staff &amp; roles" right={<span className="adm-faint text-xs">{staff.length}</span>}>
        {staff.length === 0 ? (
          <p className="text-xs adm-dim">No roles assigned yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {staff.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <span className="flex items-center gap-1.5">
                        <McHead uuid={m.uuid} name={m.name} size={16} />
                        <span className="truncate max-w-[12rem]">{m.name}</span>
                      </span>
                    </td>
                    <td>
                      <Pill tone={m.role === "SUPER_ADMIN" ? "warn" : m.role === "ADMIN" ? "pos" : "neutral"}>
                        {m.role.replace(/_/g, " ").toLowerCase()}
                      </Pill>
                    </td>
                    <td>
                      {m.role === "SUPER_ADMIN" ? (
                        <span className="adm-faint text-xs">owner · locked</span>
                      ) : (
                        <div className="flex items-center gap-2 flex-wrap">
                          <RoleAssignForm userId={m.id} current={m.role} compact />
                          <RemoveRoleButton userId={m.id} />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
