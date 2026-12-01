'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, Loader2, Check, AlertCircle, Info } from 'lucide-react';

interface AreaContent {
  id: string;
  name: string;
  state: string | null;
  h1: string | null;
  intro: string;
  body_copy: string | null;
  meta_title: string | null;
  meta_description: string | null;
}

/** Edit everything a town page shows. Saves through the area content PATCH; the public page refreshes on save. */
export default function ServiceAreaEditorPage() {
  const params = useParams();
  const siteId = params.siteId as string;
  const areaId = params.areaId as string;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const [areaLabel, setAreaLabel] = useState('');
  const [pagePath, setPagePath] = useState<string | null>(null);
  const [defaultH1, setDefaultH1] = useState('');
  const [h1, setH1] = useState('');
  const [intro, setIntro] = useState('');
  const [bodyCopy, setBodyCopy] = useState('');
  const [metaTitle, setMetaTitle] = useState('');
  const [metaDescription, setMetaDescription] = useState('');

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(`/api/sites/${siteId}/settings/service-areas/${areaId}/content`);
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed to load service area');
        const data = await res.json();
        const a = data.area as AreaContent;
        setAreaLabel(a.state ? `${a.name}, ${a.state}` : a.name);
        setPagePath(data.pagePath ?? null);
        setDefaultH1(data.defaults?.h1 || '');
        setH1(a.h1 || '');
        setIntro(a.intro || '');
        setBodyCopy(a.body_copy || '');
        setMetaTitle(a.meta_title || '');
        setMetaDescription(a.meta_description || '');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load service area');
      } finally {
        setLoading(false);
      }
    })();
  }, [siteId, areaId]);

  const save = async () => {
    try {
      setSaving(true);
      setError(null);
      setSuccess(false);
      const res = await fetch(`/api/sites/${siteId}/settings/service-areas/${areaId}/content`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ h1, intro, bodyCopy, metaTitle, metaDescription }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed to save');
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 flex items-center gap-2 text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <Link href={`/dashboard/sites/${siteId}/settings/service-areas`} className="mb-6 inline-flex items-center gap-2 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Back to Service Areas
      </Link>

      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Edit: {areaLabel || 'Service area'}</h1>
          <p className="mt-1 text-gray-600">Everything this town&apos;s page shows. Changes go live when you save. Regenerating this town&apos;s content will overwrite these edits.</p>
        </div>
        <Button onClick={save} disabled={saving} className="bg-black hover:bg-gray-800 shrink-0">
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Save Changes
        </Button>
      </div>

      {pagePath ? (
        <p className="mb-4 text-sm text-gray-500">Page: <code className="rounded bg-gray-100 px-1.5 py-0.5">{pagePath}</code></p>
      ) : (
        <div className="mb-4 flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          This town doesn&apos;t have its own page right now. It&apos;s listed by name on the Service Areas page. Your edits are saved and show up if it gets a page. Turn on &ldquo;Dedicated page&rdquo; to give it one.
        </div>
      )}

      {error && <div className="mb-4 flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="h-4 w-4 shrink-0" /> {error}</div>}
      {success && <div className="mb-4 flex items-center gap-2 rounded-lg bg-green-50 p-3 text-sm text-green-700"><Check className="h-4 w-4 shrink-0" /> Saved. The page has been refreshed.</div>}

      <div className="space-y-6">
        <Card>
          <CardHeader><h2 className="font-semibold">Top of the page</h2></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label htmlFor="h1">Page heading (H1)</Label>
              <Input id="h1" className="mt-1" value={h1} maxLength={120} onChange={(e) => setH1(e.target.value)} placeholder={defaultH1} />
              <p className="mt-1 text-xs text-gray-500">Leave blank to use &ldquo;{defaultH1}&rdquo;.</p>
            </div>
            <div>
              <Label htmlFor="intro">Intro <span className="text-gray-400 font-normal">({intro.length}/600)</span></Label>
              <Textarea id="intro" className="mt-1" rows={3} value={intro} maxLength={600} onChange={(e) => setIntro(e.target.value)} />
              <p className="mt-1 text-xs text-gray-500">The line under the heading, beside the lead form. Leave blank for a short default line.</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><h2 className="font-semibold">Search listing</h2></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label htmlFor="metaTitle">Title tag <span className="text-gray-400 font-normal">({metaTitle.length}/60)</span></Label>
              <Input id="metaTitle" className="mt-1" value={metaTitle} maxLength={70} onChange={(e) => setMetaTitle(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="metaDescription">Meta description <span className="text-gray-400 font-normal">({metaDescription.length}/155)</span></Label>
              <Textarea id="metaDescription" className="mt-1" rows={2} value={metaDescription} maxLength={200} onChange={(e) => setMetaDescription(e.target.value)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><h2 className="font-semibold">Body</h2></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label htmlFor="bodyCopy">About serving {areaLabel || 'this town'}</Label>
              <Textarea id="bodyCopy" className="mt-1" rows={10} value={bodyCopy} maxLength={6000} onChange={(e) => setBodyCopy(e.target.value)} />
              <p className="mt-1 text-xs text-gray-500">The main text section on the page. Separate paragraphs with a blank line.</p>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end">
          <Button onClick={save} disabled={saving} className="bg-black hover:bg-gray-800">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Save Changes
          </Button>
        </div>
      </div>
    </div>
  );
}
