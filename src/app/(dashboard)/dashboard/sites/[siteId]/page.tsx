'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Globe,
  Palette,
  ExternalLink,
  ArrowLeft,
  MapPin,
  RefreshCw,
  Loader2,
  Inbox,
  Building2,
  Tag,
  Wrench,
  Map,
  Award,
  Archive,
  RotateCw,
  MessageSquare,
  MapPinned,
  Search,
  Sparkles,
  Camera,
  CalendarDays,
  Bell,
  LayoutTemplate,
  UserRound,
  ClipboardList,
  FileText,
  Bot,
  BarChart3,
  Grid3x3,
} from 'lucide-react';
import { SiteStatusBadge, BuildProgressBar, isRegenerating } from '@/components/sites/site-status-badge';
import type { SiteStatus, SiteBuildProgress, TemplateId } from '@/types/database';
import { isBrandApplicable } from '@/lib/brands/brand-applicable';
import { getActiveOrgIdClient } from '@/lib/auth/active-org-client';
import { GBPConnectCard } from '@/components/sites/gbp-connect-card';
import { ReputationCard } from '@/components/sites/reputation-card';
import { GrowthOpportunitiesCard } from '@/components/sites/growth-opportunities-card';

interface SiteData {
  id: string;
  name: string;
  slug: string;
  status: SiteStatus;
  template_id: TemplateId | null;
  build_progress: SiteBuildProgress | null;
  status_message: string | null;
  settings: {
    brand_color?: string;
    logo_url?: string;
    phone?: string;
    email?: string;
    onboarding_completed?: boolean;
    about_featured_person?: { name?: string; title?: string; photo_url?: string };
    cta_text?: string;
    form_service_options?: string[];
  } | null;
  custom_domain: string | null;
  custom_domain_verified: boolean;
  created_at: string;
  locations: { id: string; name: string }[];
  services: { id: string }[];
  service_areas: { id: string }[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  site_categories: { id: string; gbp_category: any }[];
  site_brands: { id: string }[];
}

export default function SiteDashboardPage() {
  const params = useParams();
  const siteId = params.siteId as string;

  const [site, setSite] = useState<SiteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [jobSnapCount, setJobSnapCount] = useState(0);
  const [todayAppointmentCount, setTodayAppointmentCount] = useState(0);
  const [pendingAppointmentCount, setPendingAppointmentCount] = useState(0);
  const [leadTotalCount, setLeadTotalCount] = useState(0);
  const [leadNewCount, setLeadNewCount] = useState(0);
  const [showArchiveDialog, setShowArchiveDialog] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [userRole, setUserRole] = useState<string>('owner');
  // Automation queue badge (review replies etc. waiting for approval)
  const [pendingActionCount, setPendingActionCount] = useState(0);
  const [automationMode, setAutomationMode] = useState<'approve' | 'autopilot' | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sites/${siteId}/automation`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setPendingActionCount(d.counts?.pending || 0);
        setAutomationMode(d.automationMode || 'approve');
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [siteId]);

  const router = useRouter();
  const supabase = createClient();
  const appDomain = process.env.NEXT_PUBLIC_APP_DOMAIN || 'growlocal360.com';

  useEffect(() => {
    async function loadData() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      // Get profile for active org
      const activeOrgId = getActiveOrgIdClient();
      const { data: allProfiles } = await supabase
        .from('profiles')
        .select('*, organization:organizations(*)')
        .eq('user_id', user?.id)
        .order('created_at', { ascending: false });
      const profile = (activeOrgId
        ? allProfiles?.find((p: { organization_id: string }) => p.organization_id === activeOrgId)
        : allProfiles?.[0]) || allProfiles?.[0] || null;


      // Check site access for non-owners
      const role = (profile?.role as string) || 'user';
      setUserRole(role);
      if (role !== 'owner') {
        const { data: assignments } = await supabase
          .from('profile_site_assignments')
          .select('site_id')
          .eq('profile_id', profile?.id);
        const hasAssignments = assignments && assignments.length > 0;
        if (hasAssignments) {
          const canAccess = assignments.some((a: { site_id: string }) => a.site_id === siteId);
          if (!canAccess) {
            router.replace('/dashboard/sites');
            return;
          }
        } else if (role !== 'admin') {
          // User with no assignments = no access
          router.replace('/dashboard/sites');
          return;
        }
      }

      const { data: siteData } = await supabase
        .from('sites')
        .select(
          'id, name, slug, status, build_progress, status_message, settings, custom_domain, custom_domain_verified, created_at, locations(id, name), services(id), service_areas(id), site_categories(id, gbp_category:gbp_categories(gcid)), site_brands(id)'
        )
        .eq('id', siteId)
        .single();

      // Job Snaps workspace sites have no GL360 features — bounce them to Job Snaps.
      const settings = siteData?.settings as { workspace_only?: boolean } | null;
      if (settings?.workspace_only) {
        router.replace(`/dashboard/job-snaps?workspace=${siteId}`);
        return;
      }

      setSite(siteData as SiteData);

      // Fetch job snap count for this site
      const { count } = await supabase
        .from('job_snaps')
        .select('id', { count: 'exact', head: true })
        .eq('site_id', siteId);
      setJobSnapCount(count || 0);

      // Fetch today's appointment count
      const todayStr = new Date().toISOString().split('T')[0];
      const { count: todayCount } = await supabase
        .from('appointments')
        .select('id', { count: 'exact', head: true })
        .eq('site_id', siteId)
        .eq('scheduled_date', todayStr)
        .not('status', 'in', '("cancelled","no_show")');
      setTodayAppointmentCount(todayCount || 0);

      const { count: pendingCount } = await supabase
        .from('appointments')
        .select('id', { count: 'exact', head: true })
        .eq('site_id', siteId)
        .eq('status', 'pending');
      setPendingAppointmentCount(pendingCount || 0);

      // Leads: total + new
      const [{ count: leadTotal }, { count: newLeads }] = await Promise.all([
        supabase
          .from('leads')
          .select('id', { count: 'exact', head: true })
          .eq('site_id', siteId),
        supabase
          .from('leads')
          .select('id', { count: 'exact', head: true })
          .eq('site_id', siteId)
          .eq('status', 'new'),
      ]);
      setLeadTotalCount(leadTotal || 0);
      setLeadNewCount(newLeads || 0);

      setLoading(false);
    }

    loadData();
  }, [supabase, siteId]);

  // Detect if site is actively regenerating (even if we didn't trigger it this session)
  const isActivelyRegenerating = site?.status === 'active' && isRegenerating(site?.build_progress);

  // Poll for build progress when building or regenerating
  useEffect(() => {
    if (site?.status !== 'building' && !regenerating && !isActivelyRegenerating) return;

    const interval = setInterval(async () => {
      const { data: siteData } = await supabase
        .from('sites')
        .select('status, build_progress, status_message')
        .eq('id', siteId)
        .single();

      if (siteData) {
        setSite((prev) =>
          prev
            ? {
                ...prev,
                status: siteData.status,
                build_progress: siteData.build_progress,
                status_message: siteData.status_message,
              }
            : null
        );

        // Stop polling when regeneration completes or fails
        if (siteData.build_progress?.current_task === 'Complete' || siteData.build_progress?.current_task === 'Failed') {
          setRegenerating(false);
        }
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [site?.status, regenerating, isActivelyRegenerating, supabase, siteId]);

  const handleRevalidate = async () => {
    setRevalidating(true);
    try {
      const response = await fetch(`/api/sites/${siteId}/revalidate`, {
        method: 'POST',
      });
      if (response.ok) {
        // Brief visual feedback then reset
        setTimeout(() => setRevalidating(false), 1500);
      } else {
        setRevalidating(false);
      }
    } catch (error) {
      console.error('Failed to revalidate:', error);
      setRevalidating(false);
    }
  };

  const handleRegenerate = async () => {
    setRegenerating(true);
    try {
      const response = await fetch(`/api/sites/${siteId}/retry-build`, {
        method: 'POST',
      });

      if (response.ok) {
        const data = await response.json();
        setSite((prev) =>
          prev
            ? {
                ...prev,
                build_progress: {
                  total_tasks: data.totalTasks || 0,
                  completed_tasks: 0,
                  current_task: 'Starting content generation...',
                  started_at: new Date().toISOString(),
                },
              }
            : null
        );
      } else {
        setRegenerating(false);
      }
    } catch (error) {
      console.error('Failed to regenerate:', error);
      setRegenerating(false);
    }
  };

  const handleArchive = async () => {
    setArchiving(true);
    setShowArchiveDialog(false);

    try {
      const response = await fetch(`/api/sites/${siteId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'archived' }),
      });

      if (response.ok) {
        router.push('/dashboard/sites');
      }
    } catch (error) {
      console.error('Failed to archive site:', error);
    } finally {
      setArchiving(false);
    }
  };

  const handleRestore = async () => {
    setArchiving(true);

    try {
      const response = await fetch(`/api/sites/${siteId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      });

      if (response.ok) {
        setSite((prev) => prev ? { ...prev, status: 'active' as SiteStatus } : null);
      }
    } catch (error) {
      console.error('Failed to restore site:', error);
    } finally {
      setArchiving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col">
        <div className="p-6">
          <div className="animate-pulse space-y-4">
            <div className="h-8 bg-gray-200 rounded w-1/3"></div>
            <div className="h-32 bg-gray-200 rounded"></div>
          </div>
        </div>
      </div>
    );
  }

  if (!site) {
    return (
      <div className="flex flex-col">
        <div className="p-6">
          <p className="text-gray-500">The requested site could not be found.</p>
          <Button asChild className="mt-4">
            <Link href="/dashboard/sites">Back to Sites</Link>
          </Button>
        </div>
      </div>
    );
  }

  const siteUrl = site.custom_domain_verified && site.custom_domain
    ? `https://${site.custom_domain}`
    : `https://${site.slug}.${appDomain}`;

  return (
    <div className="flex flex-col">

      <div className="p-6 space-y-6">
        {/* Back Link */}
        <Link
          href="/dashboard/sites"
          className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700"
        >
          <ArrowLeft className="h-4 w-4 mr-1" />
          Back to Sites
        </Link>

        {/* Site Overview */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-gray-900">{site.name}</h1>
              <SiteStatusBadge status={site.status} progress={site.build_progress} />
            </div>
            <p className="text-gray-500 mt-1">
              {site.locations?.length || 0} location{site.locations?.length !== 1 ? 's' : ''}
              {' '} &bull; Created {new Date(site.created_at).toLocaleDateString()}
            </p>
          </div>

          {userRole !== 'user' && (
            <div className="flex items-center gap-2">
              {site.status === 'active' && (
                <Button variant="outline" size="sm" asChild>
                  <a href={siteUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="mr-2 h-4 w-4" />
                    View Site
                  </a>
                </Button>
              )}
              {site.status === 'active' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRevalidate}
                  disabled={revalidating}
                >
                  {revalidating ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RotateCw className="mr-2 h-4 w-4" />
                  )}
                  {revalidating ? 'Refreshing...' : 'Refresh Cache'}
                </Button>
              )}
              {(site.status === 'active' || site.status === 'failed') && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRegenerate}
                  disabled={regenerating}
                >
                  {regenerating ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  Regenerate Content
                </Button>
              )}
              {site.status === 'archived' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRestore}
                  disabled={archiving}
                >
                  <RotateCw className="mr-2 h-4 w-4" />
                  Restore Site
                </Button>
              )}
              {(site.status === 'active' || site.status === 'paused' || site.status === 'failed') && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowArchiveDialog(true)}
                  disabled={archiving}
                  className="text-gray-500 hover:text-gray-700"
                >
                  <Archive className="mr-2 h-4 w-4" />
                  Archive
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Archived Banner */}
        {site.status === 'archived' && (
          <Card className="border-gray-300 bg-gray-50">
            <CardContent className="pt-6">
              <p className="text-sm text-gray-600">
                This site is archived and no longer publicly accessible. Click &quot;Restore Site&quot; to make it active again.
              </p>
            </CardContent>
          </Card>
        )}

        {/* Build Progress */}
        {site.status === 'building' && site.build_progress && (
          <Card>
            <CardContent className="pt-6">
              <p className="text-sm text-gray-600 mb-2">
                {site.build_progress.current_task || 'Building your website...'}
              </p>
              <BuildProgressBar progress={site.build_progress} />
            </CardContent>
          </Card>
        )}

        {/* Regeneration Progress (active sites) */}
        {(regenerating || isActivelyRegenerating) && site.status === 'active' && site.build_progress && (
          <Card className="border-[#00ef99]/30 bg-[#00ef99]/5">
            <CardContent className="pt-6">
              <div className="flex items-center gap-2 mb-2">
                <Loader2 className="h-4 w-4 animate-spin text-[#00ef99]" />
                <p className="text-sm font-medium text-gray-700">
                  Regenerating content...
                </p>
              </div>
              <p className="text-sm text-gray-500 mb-2">
                {site.build_progress.current_task || 'Starting...'}
              </p>
              <BuildProgressBar progress={site.build_progress} />
              <p className="text-xs text-gray-400 mt-2">
                Your site remains live while content is being regenerated.
              </p>
            </CardContent>
          </Card>
        )}

        {/* Error Message */}
        {site.status === 'failed' && site.status_message && (
          <Card className="border-red-200 bg-red-50">
            <CardContent className="pt-6">
              <p className="text-sm text-red-700">{site.status_message}</p>
            </CardContent>
          </Card>
        )}

        {/* Onboarding Completed Banner */}
        {userRole !== 'user' && site.status === 'active' && site.settings?.onboarding_completed && !regenerating && !isActivelyRegenerating && (
          <Card className="border-[#00ef99]/30 bg-[#00ef99]/5">
            <CardContent className="pt-6">
              <div className="flex items-start gap-3">
                <Sparkles className="h-5 w-5 text-[#00ef99] mt-0.5 shrink-0" />
                <div className="flex-1">
                  <p className="font-medium text-gray-900">
                    Your business details are saved!
                  </p>
                  <p className="text-sm text-gray-600 mt-1">
                    Regenerate your site to update all content with your personalized voice, tone, and business details.
                  </p>
                </div>
                <Button
                  size="sm"
                  className="shrink-0 hover:opacity-90"
                  style={{ backgroundColor: '#00ef99' }}
                  onClick={handleRegenerate}
                >
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Regenerate Now
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Settings Cards */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {/* Scheduling — visible to all roles */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-cyan-100 flex items-center justify-center">
                  <CalendarDays className="h-5 w-5 text-cyan-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Scheduling</h3>
                  <p className="text-sm text-gray-500">Appointments & booking</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {todayAppointmentCount > 0
                  ? `${todayAppointmentCount} appointment${todayAppointmentCount !== 1 ? 's' : ''} today`
                  : 'No appointments today'}
                {pendingAppointmentCount > 0 && (
                  <span className="text-yellow-600 font-medium"> ({pendingAppointmentCount} pending)</span>
                )}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/scheduling`}>
                  {userRole === 'user' ? 'View My Schedule' : 'View Calendar'}
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Job Snaps — visible to all roles */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-teal-100 flex items-center justify-center">
                  <Camera className="h-5 w-5 text-teal-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Job Snaps</h3>
                  <p className="text-sm text-gray-500">Photo documentation</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {jobSnapCount} job snap{jobSnapCount !== 1 ? 's' : ''}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/job-snaps`}>
                  Manage Job Snaps
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Admin-only cards below */}
          {userRole !== 'user' && (<>

          {/* Template */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center">
                  <LayoutTemplate className="h-5 w-5 text-gray-700" />
                </div>
                <div>
                  <h3 className="font-semibold">Template</h3>
                  <p className="text-sm text-gray-500">Website design</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.template_id === 'premium' ? 'Premium' : 'Local Service Pro'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/template`}>
                  Change Template
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Branding */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center"
                  style={{ backgroundColor: site.settings?.brand_color || '#00ef99' }}
                >
                  <Palette className="h-5 w-5 text-white" />
                </div>
                <div>
                  <h3 className="font-semibold">Branding</h3>
                  <p className="text-sm text-gray-500">Logo & colors</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.settings?.logo_url
                  ? 'Logo uploaded'
                  : 'No logo uploaded yet'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/branding`}>
                  Customize Branding
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Core pages: Home / About / Contact content */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-sky-100 flex items-center justify-center">
                  <FileText className="h-5 w-5 text-sky-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Pages</h3>
                  <p className="text-sm text-gray-500">Home, About, Contact, Privacy &amp; Terms</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">Edit headings, copy and the home hero photo directly.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild><Link href={`/dashboard/sites/${siteId}/settings/pages/home`}>Home</Link></Button>
                <Button variant="outline" size="sm" asChild><Link href={`/dashboard/sites/${siteId}/settings/pages/about`}>About</Link></Button>
                <Button variant="outline" size="sm" asChild><Link href={`/dashboard/sites/${siteId}/settings/pages/contact`}>Contact</Link></Button>
                <Button variant="outline" size="sm" asChild><Link href={`/dashboard/sites/${siteId}/settings/pages/privacy`}>Privacy</Link></Button>
                <Button variant="outline" size="sm" asChild><Link href={`/dashboard/sites/${siteId}/settings/pages/terms`}>Terms</Link></Button>
                <Button variant="outline" size="sm" asChild><a href={`https://${site.custom_domain_verified && site.custom_domain ? site.custom_domain : `${site.slug}.${process.env.NEXT_PUBLIC_APP_DOMAIN || 'growlocal360.com'}`}/sitemap.xml`} target="_blank" rel="noopener noreferrer">Sitemap ↗</a></Button>
              </div>
            </CardContent>
          </Card>

          {/* About Page — Featured Person */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-purple-100 flex items-center justify-center">
                  <UserRound className="h-5 w-5 text-purple-600" />
                </div>
                <div>
                  <h3 className="font-semibold">About Page</h3>
                  <p className="text-sm text-gray-500">Featured person</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.settings?.about_featured_person?.name
                  ? `Showing ${site.settings.about_featured_person.name}`
                  : 'Using account owner'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/about-person`}>
                  Set Featured Person
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Lead Form & CTA */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
                  <ClipboardList className="h-5 w-5 text-emerald-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Lead Form &amp; CTA</h3>
                  <p className="text-sm text-gray-500">Button text, form header, services</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.settings?.cta_text
                  ? `Button: "${site.settings.cta_text}"`
                  : 'Using default button text'}
                {site.settings?.form_service_options?.length
                  ? ` · ${site.settings.form_service_options.length} dropdown options`
                  : ''}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/lead-form`}>
                  Customize Form
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Domain */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center">
                  <Globe className="h-5 w-5 text-blue-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Domain</h3>
                  <p className="text-sm text-gray-500">Custom domain</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.custom_domain
                  ? site.custom_domain_verified
                    ? site.custom_domain
                    : `${site.custom_domain} (pending)`
                  : `${site.slug}.${appDomain}`}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/domain`}>
                  Manage Domain
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Locations */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-purple-100 flex items-center justify-center">
                  <MapPin className="h-5 w-5 text-purple-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Locations</h3>
                  <p className="text-sm text-gray-500">Service areas</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.locations?.length || 0} location{site.locations?.length !== 1 ? 's' : ''} configured
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/locations`}>
                  Manage Locations
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Leads */}
          <Card className={`relative transition-colors ${leadNewCount > 0 ? 'border-amber-400 ring-2 ring-amber-100' : 'hover:border-[#00ef99]/20'}`}>
            {leadNewCount > 0 && (
              <span className="absolute -top-2 -right-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-amber-500 px-2 text-xs font-bold text-white shadow-md">
                {leadNewCount > 99 ? '99+' : leadNewCount}
                <span className="absolute -inset-0.5 animate-ping rounded-full bg-amber-400 opacity-60" />
              </span>
            )}
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-amber-100 flex items-center justify-center">
                  <Inbox className="h-5 w-5 text-amber-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Leads</h3>
                  <p className="text-sm text-gray-500">Form submissions</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="mb-4 flex items-baseline gap-4">
                <div>
                  <div className="text-3xl font-bold text-gray-900">{leadTotalCount}</div>
                  <div className="text-xs text-gray-500">total</div>
                </div>
                <div>
                  <div className={`text-3xl font-bold ${leadNewCount > 0 ? 'text-amber-600' : 'text-gray-400'}`}>
                    {leadNewCount}
                  </div>
                  <div className="text-xs text-gray-500">new</div>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/leads`}>
                  {leadNewCount > 0 ? `Review ${leadNewCount} new` : 'View Leads'}
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Notifications */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-rose-100 flex items-center justify-center">
                  <Bell className="h-5 w-5 text-rose-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Notifications</h3>
                  <p className="text-sm text-gray-500">Email + SMS alerts</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                Decide where lead alerts go and send a test
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/notifications`}>
                  Manage Notifications
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Business Info */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center">
                  <Building2 className="h-5 w-5 text-slate-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Business Info</h3>
                  <p className="text-sm text-gray-500">Name, phone & email</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {[site.settings?.phone, site.settings?.email].filter(Boolean).join(' & ') || 'Update your business details'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/business`}>
                  Edit Info
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Content Settings */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-indigo-100 flex items-center justify-center">
                  <MessageSquare className="h-5 w-5 text-indigo-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Content Settings</h3>
                  <p className="text-sm text-gray-500">Voice, tone & audience</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                Control how AI generates content for your site
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/content`}>
                  Edit Content Settings
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Local Details */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
                  <MapPinned className="h-5 w-5 text-emerald-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Local Details</h3>
                  <p className="text-sm text-gray-500">Area context</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                Local context for more relevant content
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/local-details`}>
                  Edit Local Details
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Categories */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-teal-100 flex items-center justify-center">
                  <Tag className="h-5 w-5 text-teal-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Categories</h3>
                  <p className="text-sm text-gray-500">GBP categories</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.site_categories?.length || 0} categor{(site.site_categories?.length || 0) === 1 ? 'y' : 'ies'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/categories`}>
                  Manage Categories
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Services */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-orange-100 flex items-center justify-center">
                  <Wrench className="h-5 w-5 text-orange-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Services</h3>
                  <p className="text-sm text-gray-500">Service pages</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.services?.length || 0} service{(site.services?.length || 0) !== 1 ? 's' : ''}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/services`}>
                  Manage Services
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Service Areas */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-green-100 flex items-center justify-center">
                  <Map className="h-5 w-5 text-green-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Service Areas</h3>
                  <p className="text-sm text-gray-500">Cities served</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {site.service_areas?.length || 0} service area{(site.service_areas?.length || 0) !== 1 ? 's' : ''}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/service-areas`}>
                  Manage Areas
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Primary Market */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
                  <MapPinned className="h-5 w-5 text-emerald-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Primary Market</h3>
                  <p className="text-sm text-gray-500">Target city &amp; site structure</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                Set your main city, travel strategy, and homepage structure as your business grows
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/primary-market`}>
                  Manage Market
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Search Performance */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-cyan-100 flex items-center justify-center">
                  <Search className="h-5 w-5 text-cyan-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Search Performance</h3>
                  <p className="text-sm text-gray-500">Google Search Console data</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                See what people search to find your site
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/search-performance`}>
                  View Data
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Growth Opportunities: towns from Search Console with no page yet */}
          <GrowthOpportunitiesCard siteId={siteId} />

          {/* Monthly report */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-indigo-100 flex items-center justify-center">
                  <BarChart3 className="h-5 w-5 text-indigo-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Monthly Report</h3>
                  <p className="text-sm text-gray-500">Google, search, leads, reviews</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                What Google showed, what customers did, and what was done for you, month by month. Emailed on the 1st.
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/reports`}>
                  View Report
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Rankings */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-rose-100 flex items-center justify-center">
                  <Grid3x3 className="h-5 w-5 text-rose-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Rankings</h3>
                  <p className="text-sm text-gray-500">Maps heatmap & AI visibility</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                Where the business ranks on Google Maps across town, keyword by keyword, and whether AI assistants recommend it.
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/rankings`}>
                  View Rankings
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Google Business Profile */}
          <GBPConnectCard siteId={siteId} />

          {/* Reputation */}
          <ReputationCard siteId={siteId} />

          {/* Automation: review replies now, GBP posts / photos / social next */}
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
                  <Bot className="h-5 w-5 text-emerald-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Automation</h3>
                  <p className="text-sm text-gray-500">
                    {automationMode === 'autopilot' ? 'Autopilot on' : automationMode === 'approve' ? 'Approve first' : 'Review replies'}
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {pendingActionCount > 0 ? (
                  <span className="text-yellow-700 font-medium">{pendingActionCount} draft{pendingActionCount !== 1 ? 's' : ''} waiting for you</span>
                ) : (
                  'Nothing waiting for approval'
                )}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/automation`}>
                  {pendingActionCount > 0 ? 'Review drafts' : 'Open Automation'}
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Brands — only for applicable industries */}
          {((site.site_brands?.length || 0) > 0 ||
            isBrandApplicable(
              (site.site_categories || [])
                .map((c) => c.gbp_category?.gcid)
                .filter((g): g is string => !!g)
            )) && (
          <Card className="hover:border-[#00ef99]/20 transition-colors">
            <CardHeader>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg bg-pink-100 flex items-center justify-center">
                  <Award className="h-5 w-5 text-pink-600" />
                </div>
                <div>
                  <h3 className="font-semibold">Brands</h3>
                  <p className="text-sm text-gray-500">Product brands</p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {(site.site_brands?.length || 0) > 0
                  ? `${site.site_brands.length} brand${site.site_brands.length !== 1 ? 's' : ''}`
                  : 'No brands yet'}
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/sites/${siteId}/settings/brands`}>
                  Manage Brands
                </Link>
              </Button>
            </CardContent>
          </Card>
          )}

          </>)}
        </div>
      </div>

      {/* Archive Confirmation Dialog */}
      <Dialog open={showArchiveDialog} onOpenChange={setShowArchiveDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive Site</DialogTitle>
            <DialogDescription>
              Are you sure you want to archive <strong>{site.name}</strong>? The site will
              no longer be publicly accessible. You can restore it at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowArchiveDialog(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleArchive}
              disabled={archiving}
            >
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
