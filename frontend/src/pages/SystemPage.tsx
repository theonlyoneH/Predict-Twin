/** Admin page for the system itself (/system): for now database storage and data retention. */
import { useAuth } from '../auth';
import { PageHeader } from '../components/Shell';
import { StorageCard } from '../components/StorageCard';
import { EmptyState } from '../components/ui';

export function SystemPage() {
  const { can } = useAuth();
  if (!can('admin')) {
    return (
      <>
        <PageHeader title="System" />
        <EmptyState title="Admins only">Only an admin can see the storage and run a cleanup.</EmptyState>
      </>
    );
  }
  return (
    <>
      <PageHeader title="System" subtitle="Database storage and how long data is kept" />
      <StorageCard />
    </>
  );
}
