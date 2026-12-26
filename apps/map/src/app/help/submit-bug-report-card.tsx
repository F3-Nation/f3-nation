"use client";

import { FeedbackType } from "~/map-constants";
import type { FeedbackSchema } from "~/map-constants";

import { feedbackSchema } from "@acme/shared/app/constants";

import { Button } from "@acme/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@acme/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useForm,
} from "@acme/ui/form";
import { Input } from "@acme/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@acme/ui/select";
import { Textarea } from "@acme/ui/textarea";
import { toast } from "@acme/ui/toast";

import { orpc, useMutation } from "~/orpc/react";

const typeToTitle = (type: FeedbackType) => {
  switch (type) {
    case "bug":
      return "Bug Report";
    case "feature request":
      return "Feature Request";
    case "feedback":
      return "Feedback";
    default:
      return "Other";
  }
};

export const SubmitBugReportCard = () => {
  const submitFeedback = useMutation(orpc.map.submitFeedback.mutationOptions());
  const form = useForm({
    schema: feedbackSchema,
    defaultValues: {
      type: "feedback",
      subject: "",
      description: "",
      email: "",
    },
  });

  const type = form.watch("type");

  const onSubmit = async (values: FeedbackSchema) => {
    try {
      await submitFeedback.mutateAsync(values);
      toast.success(`${typeToTitle(values.type)} submitted`);
      // Only clear the form if the visitor hasn't started a new message
      // while this one was in flight -- otherwise the reset would erase
      // the draft they're now typing. Compared field by field rather than
      // via JSON.stringify, since the defaultValues object and the
      // schema-validated `values` object don't declare their keys in the
      // same order and would never compare equal. The schema trims the subject
      // and description, so the boxes' text is trimmed here too.
      const current = form.getValues();
      const unchangedSinceSubmit =
        current.type === values.type &&
        current.subject.trim() === values.subject &&
        current.description.trim() === values.description &&
        current.email === values.email;
      if (unchangedSinceSubmit) {
        form.reset();
      }
    } catch {
      toast.error("Failed to submit. Please try again.");
    }
  };

  return (
    <Form {...form}>
      <Card>
        <CardHeader>
          <CardTitle>Send us a message</CardTitle>
          <CardDescription>What would you like to tell us?</CardDescription>
        </CardHeader>
        <CardContent className="grid">
          <div className="grid sm:grid-cols-1">
            <div className="grid gap-2">
              <FormField
                control={form.control}
                name="type"
                render={({ field }) => (
                  <FormItem className="py-1">
                    <FormLabel>Type</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {FeedbackType.map((type) => (
                          <SelectItem key={type} value={type}>
                            {typeToTitle(type)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </div>
          <div className="grid gap-2">
            <FormField
              control={form.control}
              name="subject"
              render={({ field }) => (
                <FormItem className="py-1">
                  <FormLabel>Subject</FormLabel>
                  <FormControl>
                    <Input
                      value={field.value}
                      onChange={field.onChange}
                      placeholder={
                        type === "bug"
                          ? "When I do x, y happens, but I expected z"
                          : type === "feature request"
                            ? "I would like to see ..."
                            : type === "feedback"
                              ? "I have feedback about ..."
                              : "Other"
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <div className="grid gap-2">
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem className="py-1">
                  <FormLabel>Description</FormLabel>
                  <FormControl>
                    <Textarea
                      value={field.value}
                      onChange={field.onChange}
                      placeholder="Please include all information relevant to your issue."
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <div className="grid gap-2">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem className="py-1">
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input
                      value={field.value}
                      onChange={field.onChange}
                      placeholder="Please include your email if you'd like us to follow up with you."
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </CardContent>
        <CardFooter className="justify-between space-x-2">
          <Button
            size="sm"
            className="bg-black text-white hover:bg-gray-800"
            type="button"
            disabled={submitFeedback.isPending}
            onClick={() => {
              void form.handleSubmit(onSubmit, () =>
                window.alert("form error"),
              )();
            }}
          >
            Submit
          </Button>
        </CardFooter>
      </Card>
    </Form>
  );
};
