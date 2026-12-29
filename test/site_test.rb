# SPDX-License-Identifier: MPL-2.0
# Checks the built site: bundle exec jekyll build && bundle exec ruby test/site_test.rb
require "minitest/autorun"
require "nokogiri"
require "uri"
require "yaml"

class SiteTest < Minitest::Test
  ROOT = File.expand_path("..", __dir__)
  CONFIG = YAML.load_file("#{ROOT}/_config.yml")
  PAGES = Dir["#{ROOT}/_site/**/*.html"].to_h { |path| [path.delete_prefix("#{ROOT}/_site"), Nokogiri::HTML5(File.read(path))] }

  def test_the_site_is_built_for_its_own_domain
    assert_equal "https://#{File.read("#{ROOT}/CNAME").strip}", CONFIG["url"]
    assert_equal "", CONFIG["baseurl"], "a custom domain serves the site from its root"
  end

  def test_both_languages_have_the_same_texts
    english, italian = %w[en it].map { |lang| keys(YAML.load_file("#{ROOT}/_data/#{lang}.yml")) }
    assert_equal english, italian
  end

  def test_every_page_links_to_its_other_language
    { "/index.html" => "/it/", "/it/index.html" => "/",
      "/privacy/index.html" => "/it/privacy/", "/it/privacy/index.html" => "/privacy/",
      "/testers/index.html" => "/it/testers/", "/it/testers/index.html" => "/testers/" }.each do |page, other|
      assert_equal [other], PAGES.fetch(page).css(".site-header nav a").map { |a| a["href"] }, page
    end
  end

  def test_internal_links_lead_somewhere
    PAGES.each do |page, html|
      html.css("[href], [src]").filter_map { |node| node["href"] || node["src"] }.each do |address|
        path = address.delete_prefix(CONFIG["url"])
        next if path.match?(/\A(https?:|mailto:|#)/)

        assert path.start_with?("#{CONFIG["baseurl"]}/"), "#{page}: #{address} ignores the base path"
        file = "#{ROOT}/_site#{path.delete_prefix(CONFIG["baseurl"])}"
        file += "index.html" if file.end_with?("/")
        assert File.file?(file), "#{page}: #{address} is missing"
      end
    end
  end

  def test_every_page_gives_the_contact_address
    PAGES.each { |page, html| assert html.at_css("a[href='mailto:#{CONFIG["email"]}']"), page }
  end

  def test_the_testers_page_shows_every_text_it_needs
    PAGES.slice("/testers/index.html", "/it/testers/index.html").each do |page, html|
      empty = html.css("main h2, main p:not(.status-line), main a").select { |node| node.text.strip.empty? }
      assert_empty empty, page
      assert_includes html.css("main h2").map(&:text), "Android", page
    end
  end

  def test_the_feedback_email_holds_the_three_questions
    { "/testers/index.html" => "en", "/it/testers/index.html" => "it" }.each do |page, lang|
      texts = YAML.load_file("#{ROOT}/_data/#{lang}.yml")["feedback"]
      body = PAGES.fetch(page).css("a[href*='body=']").map { |a| URI.decode_uri_component(a["href"][/body=(.*)/, 1]) }
      assert_equal 1, body.length, page
      assert_equal texts["questions"].flat_map { |question| [question, ""] } << texts["device"], body.first.split("\r\n"), page
    end
  end

  private

  def keys(node, path = "")
    node.is_a?(Hash) ? node.flat_map { |key, value| keys(value, "#{path}/#{key}") } : [path]
  end
end
